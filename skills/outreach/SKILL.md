---
name: outreach
description: Discover verified published hiring contacts and compose grounded, concise recruiter outreach emails anchored in real candidate facts and sourced company context.
---

# Outreach

1. Call `find_company_contact` (`application_inbox` / `named_recruiter`). Never guess email patterns or fabricate fallback addresses; if none exist, suggest applying via portal or adding a contact manually.
2. Generate draft emails using `prepare_outreach_email` (default mode creates a Gmail draft, keeping claims concise and cited via confirmed `profile_facts`).
3. Show recipient, subject, attachments check, and exact body preview and ask naturally whether to send (no confirmation codes).
4. Sensitive contacts (`generic_info`, `personal`) always require explicit user confirmation; suppressed/bounced domains are permanently blocked.
