---
name: daily-briefings
description: Compose concise morning or end-of-day job search briefings combining fresh high-scoring jobs, pending approvals, unread interview emails, calendar events, and stalled tasks.
---

# Daily Briefings

1. Gather strictly measured backend counts via `generate_daily_report`, `get_scraping_status`, and inbox/calendar summaries—never invent numbers.
2. Respect quiet hours and proactive notification daily caps. Skip empty sections cleanly.
3. Order concisely: top fresh job matches (`>= bar`), pending approvals count, urgent inbox/interview events today, paused/takeover tasks waiting on the user, and one clear next action suggestion.
4. Format strictly as short plain-text lines readable on a phone screen (no markdown tables, no raw UUIDs).
