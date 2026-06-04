const taskForm = document.getElementById('task-form');
const titleField = document.getElementById('title');
const descriptionField = document.getElementById('description');
const dueDateField = document.getElementById('dueDate');
const taskList = document.getElementById('task-list');
const cancelEdit = document.getElementById('cancel-edit');
const settingsForm = document.getElementById('settings-form');
const reminderEmailField = document.getElementById('reminderEmail');
const timeZoneField = document.getElementById('timeZone');
const settingsStatus = document.getElementById('settings-status');

let editingId = null;

const API_BASE = (() => {
  const { protocol, hostname, port } = window.location;

  if (protocol === 'file:') {
    return 'http://localhost:4000';
  }

  if ((hostname === 'localhost' || hostname === '127.0.0.1') && port && port !== '4000') {
    return 'http://localhost:4000';
  }

  return '';
})();

function apiUrl(path) {
  return `${API_BASE}${path}`;
}

async function fetchTasks() {
  const response = await fetch(apiUrl('/api/tasks'));
  if (!response.ok) {
    const message = await response.text();
    throw new Error(message || 'Unable to load tasks.');
  }
  return response.json();
}

async function fetchSettings() {
  const response = await fetch(apiUrl('/api/settings'));
  if (!response.ok) {
    const message = await response.text();
    throw new Error(message || 'Unable to load settings.');
  }
  return response.json();
}

function formatDueDate(dateString) {
  if (!dateString) return 'No due date';
  const date = new Date(dateString);
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  });
}

function buildTaskCard(task) {
  const element = document.createElement('article');
  element.className = 'task-card';

  const completedLabel = task.completed ? 'Completed' : 'Pending';

  element.innerHTML = `
    <div class="card-row">
      <div>
        <h3 class="task-title">${escapeHtml(task.title)}</h3>
        <p class="task-description">${escapeHtml(task.description || 'No description')}</p>
      </div>
      <span class="badge ${task.completed ? 'badge-complete' : 'badge-pending'}">${completedLabel}</span>
    </div>

    <div class="task-meta">
      <span>Created ${new Date(task.createdAt).toLocaleDateString()}</span>
      <span>Due ${formatDueDate(task.dueDate)}</span>
    </div>

    <div class="task-actions">
      <button onclick="startEdit(${task.id})">Edit</button>
      <button onclick="toggleCompletion(${task.id}, ${task.completed})">${task.completed ? 'Reopen' : 'Complete'}</button>
      <button onclick="deleteTask(${task.id})" style="color: #fca5a5;">Delete</button>
    </div>
  `;

  return element;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

async function refreshTasks() {
  taskList.innerHTML = '<p>Loading tasks...</p>';

  try {
    const tasks = await fetchTasks();
    taskList.innerHTML = '';

    if (!tasks.length) {
      taskList.innerHTML = '<p style="color: var(--muted);">No tasks yet. Add your first task to get started.</p>';
      return;
    }

    tasks.forEach(task => taskList.appendChild(buildTaskCard(task)));
  } catch (error) {
    taskList.innerHTML = `<p style="color: #fca5a5;">${escapeHtml(error.message)}</p>`;
  }
}

function setSettingsStatus(message, isError = false) {
  settingsStatus.textContent = message;
  settingsStatus.style.color = isError ? '#fca5a5' : 'var(--muted)';
}

async function loadSettings() {
  try {
    const settings = await fetchSettings();
    reminderEmailField.value = settings.reminderEmail || '';
    timeZoneField.value = settings.timeZone || 'Asia/Kolkata';
    setSettingsStatus('Settings loaded.');
  } catch (error) {
    setSettingsStatus(error.message, true);
  }
}

function resetForm() {
  editingId = null;
  taskForm.reset();
  cancelEdit.classList.add('hidden');
}

async function saveTask(event) {
  event.preventDefault();

  const payload = {
    title: titleField.value,
    description: descriptionField.value,
    dueDate: dueDateField.value || null
  };

  const url = editingId ? `/api/tasks/${editingId}` : '/api/tasks';
  const method = editingId ? 'PUT' : 'POST';

  const response = await fetch(apiUrl(url), {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || 'Unable to save task.');
  }

  resetForm();
  await refreshTasks();
}

async function toggleCompletion(id, completed) {
  const response = await fetch(apiUrl(`/api/tasks/${id}`), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ completed: !completed })
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || 'Unable to update task.');
  }

  await refreshTasks();
}

async function deleteTask(id) {
  if (!confirm('Delete this task?')) return;

  const response = await fetch(apiUrl(`/api/tasks/${id}`), { method: 'DELETE' });
  if (!response.ok && response.status !== 204) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || 'Unable to delete task.');
  }

  await refreshTasks();
}

async function startEdit(id) {
  const tasks = await fetchTasks();
  const task = tasks.find(item => item.id === id);
  if (!task) return;

  editingId = task.id;
  titleField.value = task.title;
  descriptionField.value = task.description || '';
  dueDateField.value = task.dueDate ? new Date(task.dueDate).toISOString().slice(0, 10) : '';
  cancelEdit.classList.remove('hidden');
  titleField.focus();
}

cancelEdit.addEventListener('click', resetForm);
taskForm.addEventListener('submit', async event => {
  try {
    await saveTask(event);
  } catch (error) {
    alert(error.message);
  }
});

settingsForm.addEventListener('submit', async event => {
  event.preventDefault();

  const payload = {
    reminderEmail: reminderEmailField.value.trim(),
    timeZone: timeZoneField.value.trim()
  };

  try {
    const response = await fetch(apiUrl('/api/settings'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error || 'Unable to save settings.');
    }

    setSettingsStatus('Reminder settings saved.');
  } catch (error) {
    setSettingsStatus(error.message, true);
  }
});

refreshTasks().catch(error => {
  taskList.innerHTML = `<p style="color: #fca5a5;">${escapeHtml(error.message)}</p>`;
});

loadSettings();

window.startEdit = startEdit;
window.toggleCompletion = toggleCompletion;
window.deleteTask = deleteTask;
