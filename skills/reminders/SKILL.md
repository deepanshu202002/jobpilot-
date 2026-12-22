---
name: reminders
description: Schedule one-shot reminders and recurring cron checks in the user's timezone, list scheduled tasks, and cancel schedules cleanly.
---

# Reminders & Scheduled Tasks

1. Parse exact time expression (`at` ISO timestamp in user's local timezone for one-shot; 5-field cron + `tz` for recurring).
2. Store persistent reminders through the proactive scheduler tool so they survive server restarts and deliver asynchronously via the rate-limited outbox.
3. For recurring interview prep, morning briefings, or deadline nudges, respect quiet hours and deduplicate identical reminders.
4. Confirm creation with human-readable local date/time (never raw UTC alone) and how to cancel.
