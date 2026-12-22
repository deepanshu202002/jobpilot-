---
name: follow-up
description: Draft a single polite follow-up for pending applications or paused tasks after an appropriate waiting interval without spamming contacts.
---

# Follow-Up

1. Check existing outreach history and domain cooldown (`get_application_status`, `get_company_context`). Only draft one polite follow-up per application after waiting period expires and only if no reply/rejection/bounce arrived.
2. Never auto-send follow-ups silently; always prepare as draft + request approval unless `full_auto_test` + user settings explicitly authorize it.
3. For paused user tasks (e.g. pending login takeover or stale digest), nudge once politely within notification caps rather than repeating in loops.
