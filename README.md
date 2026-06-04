# Task Management Application

A professional task management application with:

- Pure Node.js REST API backend
- JSON file storage for durable task persistence
- Responsive frontend with task creation, editing, completion, and deletion

## Run locally

1. Install dependencies:

```bash
npm install
```

2. Start the application:

```bash
npm start
```

3. Open the app in your browser:

```text
http://localhost:4000
```

## Features

- Create, update, delete tasks
- Mark tasks as completed
- Set due dates
- Responsive layout for desktop and mobile
- Single-server deployment serving frontend and API together

## Notes

- The app runs on built-in Node.js modules only, so there are no runtime dependencies to install.
- Task data is stored in `data/tasks.json`.
- Reminder recipients can be managed from the in-app Reminder Settings panel, which stores values in `data/settings.json`.
- Due-date email reminders require SMTP settings in your environment:

```bash
EMAIL_TO=you@example.com
EMAIL_FROM=task-manager@example.com
EMAIL_SMTP_HOST=smtp.example.com
EMAIL_SMTP_PORT=465
EMAIL_SMTP_SECURE=true
EMAIL_SMTP_USER=task-manager@example.com
EMAIL_SMTP_PASS=your-password
```

- The reminder job runs when the server starts and then repeats every hour by default. You can change the check frequency with `REMINDER_CHECK_INTERVAL_MS`.
- Set `TASK_TIME_ZONE` if you want reminder dates to be evaluated in a specific timezone, such as `Asia/Kolkata`.
