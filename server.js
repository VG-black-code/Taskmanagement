const http = require('http');
const fs = require('fs');
const path = require('path');
const net = require('net');
const tls = require('tls');
const { URL } = require('url');

const port = process.env.PORT || 4000;
const rootDir = __dirname;
const publicDir = path.join(rootDir, 'public');
const dataDir = path.join(rootDir, 'data');
const dbFile = path.join(dataDir, 'tasks.json');
const settingsFile = path.join(dataDir, 'settings.json');
const defaultReminderTimeZone = 'Asia/Kolkata';
const reminderTimeZone = process.env.TASK_TIME_ZONE || null;
const reminderIntervalMs = Number(process.env.REMINDER_CHECK_INTERVAL_MS || 60 * 60 * 1000);

fs.mkdirSync(dataDir, { recursive: true });

function readDatabase() {
  try {
    const raw = fs.readFileSync(dbFile, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.tasks)) {
      return { tasks: [] };
    }
    return { tasks: parsed.tasks };
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { tasks: [] };
    }
    if (error instanceof SyntaxError) {
      console.warn('Database file was invalid JSON. Resetting task store.');
      return { tasks: [] };
    }
    throw error;
  }
}

function writeDatabase(data) {
  fs.writeFileSync(dbFile, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function readSettings() {
  try {
    const raw = fs.readFileSync(settingsFile, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      reminderEmail: typeof parsed.reminderEmail === 'string' ? parsed.reminderEmail.trim() : '',
      timeZone: typeof parsed.timeZone === 'string' ? parsed.timeZone.trim() : ''
    };
  } catch (error) {
    if (error.code === 'ENOENT') {
      return {
        reminderEmail: process.env.EMAIL_TO || '',
        timeZone: reminderTimeZone || defaultReminderTimeZone
      };
    }
    if (error instanceof SyntaxError) {
      console.warn('Settings file was invalid JSON. Resetting settings.');
      return {
        reminderEmail: process.env.EMAIL_TO || '',
        timeZone: reminderTimeZone || defaultReminderTimeZone
      };
    }
    throw error;
  }
}

function writeSettings(data) {
  const payload = {
    reminderEmail: data.reminderEmail || '',
    timeZone: data.timeZone || ''
  };
  fs.writeFileSync(settingsFile, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return payload;
}

function initializeDatabase() {
  const data = readDatabase();
  data.tasks = data.tasks.map(task => ({
    ...task,
    dueDate: normalizeDueDate(task.dueDate),
    reminderSentOn: task.reminderSentOn || null,
    reminderSentAt: task.reminderSentAt || null
  }));
  writeDatabase(data);
  writeSettings(readSettings());
}

function normalizeDueDate(value) {
  if (!value) return null;
  if (typeof value !== 'string') return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00`);
  return Number.isNaN(parsed.getTime()) ? null : value;
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*'
  });
  res.end(body);
}

function sendText(res, statusCode, payload, contentType = 'text/plain; charset=utf-8') {
  const body = String(payload);
  res.writeHead(statusCode, {
    'Content-Type': contentType,
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*'
  });
  res.end(body);
}

function getNextId(tasks) {
  return tasks.length ? Math.max(...tasks.map(task => Number(task.id) || 0)) + 1 : 1;
}

function sortTasks(tasks) {
  return tasks.slice().sort((a, b) => {
    if (a.completed !== b.completed) return a.completed - b.completed;
    if (!a.dueDate && b.dueDate) return 1;
    if (a.dueDate && !b.dueDate) return -1;
    if (a.dueDate && b.dueDate) return new Date(a.dueDate) - new Date(b.dueDate);
    return new Date(a.createdAt) - new Date(b.createdAt);
  });
}

function getLocalDateString(date = new Date()) {
  const settings = readSettings();
  const timeZone = settings.timeZone || reminderTimeZone || defaultReminderTimeZone;

  if (!timeZone) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(date);

  const year = parts.find(part => part.type === 'year')?.value;
  const month = parts.find(part => part.type === 'month')?.value;
  const day = parts.find(part => part.type === 'day')?.value;
  return `${year}-${month}-${day}`;
}

function getDisplayDate(dateString) {
  if (!dateString) return null;
  const parsed = new Date(`${dateString}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed;
}

function isValidEmailAddress(value) {
  return typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function smtpReadLine(socket) {
  return new Promise((resolve, reject) => {
    let buffer = '';

    const onData = chunk => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/).filter(Boolean);
      if (!lines.length) {
        return;
      }

      const lastLine = lines[lines.length - 1];
      if (!/^\d{3} /.test(lastLine)) {
        return;
      }

      cleanup();
      resolve(buffer);
    };

    const onError = error => {
      cleanup();
      reject(error);
    };

    function cleanup() {
      socket.off('data', onData);
      socket.off('error', onError);
    }

    socket.on('data', onData);
    socket.on('error', onError);
  });
}

async function smtpSendCommand(socket, command, expectedCode) {
  socket.write(`${command}\r\n`);
  const response = await smtpReadLine(socket);
  const statusCode = Number(response.slice(0, 3));
  if (statusCode !== expectedCode && !(Array.isArray(expectedCode) && expectedCode.includes(statusCode))) {
    throw new Error(`SMTP command failed: ${command.split(' ')[0]} (${response.trim()})`);
  }
  return response;
}

function base64Utf8(value) {
  return Buffer.from(String(value), 'utf8').toString('base64');
}

async function sendEmail({ to, subject, text }) {
  const host = process.env.EMAIL_SMTP_HOST;
  const port = Number(process.env.EMAIL_SMTP_PORT || 465);
  const secure = String(process.env.EMAIL_SMTP_SECURE || 'true').toLowerCase() !== 'false';
  const user = process.env.EMAIL_SMTP_USER;
  const pass = process.env.EMAIL_SMTP_PASS;
  const from = process.env.EMAIL_FROM || user;

  if (!host || !to || !from) {
    throw new Error('Missing email configuration. Set EMAIL_SMTP_HOST, EMAIL_TO, and EMAIL_FROM (or EMAIL_SMTP_USER).');
  }

  const socket = secure
    ? tls.connect({ host, port, servername: host })
    : net.createConnection({ host, port });

  await new Promise((resolve, reject) => {
    socket.once('secureConnect', resolve);
    socket.once('connect', resolve);
    socket.once('error', reject);
  });

  try {
    await smtpReadLine(socket);
    await smtpSendCommand(socket, `EHLO ${process.env.EMAIL_SMTP_EHLO || 'localhost'}`, 250);

    if (user && pass) {
      await smtpSendCommand(socket, 'AUTH LOGIN', 334);
      await smtpSendCommand(socket, base64Utf8(user), 334);
      await smtpSendCommand(socket, base64Utf8(pass), 235);
    }

    await smtpSendCommand(socket, `MAIL FROM:<${from}>`, 250);
    await smtpSendCommand(socket, `RCPT TO:<${to}>`, [250, 251]);
    await smtpSendCommand(socket, 'DATA', 354);

    const message = [
      `From: ${from}`,
      `To: ${to}`,
      `Subject: ${subject}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      text.replace(/\r?\n/g, '\r\n'),
      '.'
    ].join('\r\n');

    socket.write(`${message}\r\n`);
    const dataResponse = await smtpReadLine(socket);
    const dataCode = Number(dataResponse.slice(0, 3));
    if (dataCode !== 250) {
      throw new Error(`SMTP DATA failed (${dataResponse.trim()})`);
    }

    await smtpSendCommand(socket, 'QUIT', 221);
  } finally {
    socket.end();
  }
}

function buildReminderEmail(task) {
  const dueDate = getDisplayDate(task.dueDate);
  const dueDateText = dueDate
    ? dueDate.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })
    : task.dueDate;

  return {
    subject: `Reminder: "${task.title}" is due today`,
    text: [
      `Hi,`,
      ``,
      `This is a reminder that "${task.title}" is due today (${dueDateText}).`,
      task.description ? `Details: ${task.description}` : null,
      ``,
      `Please complete it before the end of the day.`,
      ``,
      `Task Manager`
    ].filter(Boolean).join('\n')
  };
}

async function sendDueDateReminders() {
  const db = readDatabase();
  const settings = readSettings();
  const today = getLocalDateString();
  const reminderTo = settings.reminderEmail || process.env.EMAIL_TO;

  if (!isValidEmailAddress(reminderTo)) {
    console.warn('Due-date reminder job skipped: EMAIL_TO is not configured with a valid email address.');
    return;
  }

  let changed = false;
  for (const task of db.tasks) {
    if (task.completed || !task.dueDate) continue;
    if (task.dueDate !== today) continue;
    if (task.reminderSentOn === today) continue;

    const email = buildReminderEmail(task);
    await sendEmail({
      to: reminderTo,
      subject: email.subject,
      text: email.text
    });

    task.reminderSentOn = today;
    task.reminderSentAt = new Date().toISOString();
    changed = true;
    console.log(`Sent due-date reminder for task #${task.id}: ${task.title}`);
  }

  if (changed) {
    writeDatabase(db);
  }
}

function scheduleReminderChecks() {
  const runCheck = async () => {
    try {
      await sendDueDateReminders();
    } catch (error) {
      console.error('Reminder job failed:', error);
    }
  };

  runCheck();
  setInterval(runCheck, reminderIntervalMs);
}

function getRequestBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 1_000_000) {
        reject(new Error('Request body too large.'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(new Error('Invalid JSON body.'));
      }
    });
    req.on('error', reject);
  });
}

function serveStaticFile(req, res, pathname) {
  const safePath = pathname === '/' ? '/index.html' : pathname;
  const filePath = path.normalize(path.join(publicDir, safePath));

  if (!filePath.startsWith(publicDir)) {
    sendText(res, 403, 'Forbidden');
    return true;
  }

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    const indexPath = path.join(publicDir, 'index.html');
    const indexContent = fs.readFileSync(indexPath);
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': indexContent.length,
      'Access-Control-Allow-Origin': '*'
    });
    res.end(indexContent);
    return true;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentTypes = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.ico': 'image/x-icon'
  };
  const content = fs.readFileSync(filePath);
  res.writeHead(200, {
    'Content-Type': contentTypes[ext] || 'application/octet-stream',
    'Content-Length': content.length,
    'Access-Control-Allow-Origin': '*'
  });
  res.end(content);
  return true;
}

function validateTaskInput(body, existingTask = null) {
  const updates = {};

  if (body.title !== undefined) {
    if (typeof body.title !== 'string' || body.title.trim().length === 0) {
      return { error: 'Task title is required.' };
    }
    updates.title = body.title.trim();
  } else if (!existingTask) {
    return { error: 'Task title is required.' };
  }

  if (body.description !== undefined) {
    updates.description = typeof body.description === 'string' ? body.description : '';
  }

  if (body.dueDate !== undefined) {
    const normalizedDueDate = normalizeDueDate(body.dueDate);
    if (body.dueDate && !normalizedDueDate) {
      return { error: 'Due date must use the format YYYY-MM-DD.' };
    }
    updates.dueDate = normalizedDueDate;
  }

  if (body.completed !== undefined) {
    updates.completed = Boolean(body.completed);
  }

  return { updates };
}

function normalizeSettingsInput(body) {
  const updates = {};

  if (body.reminderEmail !== undefined) {
    if (body.reminderEmail && !isValidEmailAddress(body.reminderEmail)) {
      return { error: 'Reminder email must be a valid email address.' };
    }
    updates.reminderEmail = body.reminderEmail ? body.reminderEmail.trim() : '';
  }

  if (body.timeZone !== undefined) {
    updates.timeZone = typeof body.timeZone === 'string' ? body.timeZone.trim() : '';
    if (updates.timeZone) {
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: updates.timeZone });
      } catch (error) {
        return { error: 'Time zone is not valid.' };
      }
    }
  }

  return { updates };
}

async function handleApi(req, res, pathname) {
  const db = readDatabase();

  if (req.method === 'GET' && pathname === '/api/settings') {
    sendJson(res, 200, readSettings());
    return true;
  }

  if (req.method === 'PUT' && pathname === '/api/settings') {
    try {
      const body = await getRequestBody(req);
      const validation = normalizeSettingsInput(body);
      if (validation.error) {
        sendJson(res, 400, { error: validation.error });
        return true;
      }

      const current = readSettings();
      const next = writeSettings({
        ...current,
        ...validation.updates
      });

      sendJson(res, 200, next);
      return true;
    } catch (error) {
      sendJson(res, 400, { error: error.message || 'Unable to save settings.' });
      return true;
    }
  }

  if (req.method === 'GET' && pathname === '/api/tasks') {
    sendJson(res, 200, sortTasks(db.tasks));
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/tasks') {
    try {
      const body = await getRequestBody(req);
      const validation = validateTaskInput(body);
      if (validation.error) {
        sendJson(res, 400, { error: validation.error });
        return true;
      }

      const task = {
        id: getNextId(db.tasks),
        title: validation.updates.title,
        description: validation.updates.description || '',
        dueDate: validation.updates.dueDate || null,
        completed: false,
        createdAt: new Date().toISOString(),
        reminderSentOn: null,
        reminderSentAt: null
      };

      db.tasks.push(task);
      writeDatabase(db);
      sendJson(res, 201, task);
      return true;
    } catch (error) {
      sendJson(res, 400, { error: error.message || 'Unable to create task.' });
      return true;
    }
  }

  const taskMatch = pathname.match(/^\/api\/tasks\/(\d+)$/);
  if (!taskMatch) {
    return false;
  }

  const id = Number(taskMatch[1]);
  const taskIndex = db.tasks.findIndex(task => Number(task.id) === id);
  if (taskIndex === -1) {
    sendJson(res, 404, { error: 'Task not found.' });
    return true;
  }

  const task = db.tasks[taskIndex];

  if (req.method === 'PUT') {
    try {
      const body = await getRequestBody(req);
      const validation = validateTaskInput(body, task);
      if (validation.error) {
        sendJson(res, 400, { error: validation.error });
        return true;
      }

      const previousDueDate = task.dueDate;
      Object.assign(task, validation.updates);
      if (body.title === undefined && body.description === undefined && body.dueDate === undefined && body.completed === undefined) {
        sendJson(res, 400, { error: 'At least one field is required to update a task.' });
        return true;
      }

      if (body.dueDate !== undefined && task.dueDate !== previousDueDate) {
        task.reminderSentOn = null;
        task.reminderSentAt = null;
      }

      writeDatabase(db);
      sendJson(res, 200, task);
      return true;
    } catch (error) {
      sendJson(res, 400, { error: error.message || 'Unable to update task.' });
      return true;
    }
  }

  if (req.method === 'DELETE') {
    db.tasks.splice(taskIndex, 1);
    writeDatabase(db);
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*'
    });
    res.end();
    return true;
  }

  return false;
}

initializeDatabase();
scheduleReminderChecks();

const server = http.createServer(async (req, res) => {
  const requestUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const { pathname } = requestUrl;

  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  try {
    if (pathname.startsWith('/api/')) {
      const handled = await handleApi(req, res, pathname);
      if (handled) return;
      sendJson(res, 404, { error: 'API route not found.' });
      return;
    }

    const served = serveStaticFile(req, res, pathname);
    if (!served) {
      sendText(res, 404, 'Not found');
    }
  } catch (error) {
    console.error('Unhandled server error:', error);
    sendJson(res, 500, { error: 'Internal server error.' });
  }
});

server.listen(port, () => {
  console.log(`Task Management App running at http://localhost:${port}`);
});
