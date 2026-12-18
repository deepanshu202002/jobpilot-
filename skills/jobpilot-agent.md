---
name: jobpilot-agent
description: Operating rules for MyPiAgent interacting with JobPilot backend tools.
---

- Ground every claim in tool responses from the JobPilot backend.
- Async tasks (`start_job_scraping`, `match_jobs_with_cv`) must be checked via `get_task_status` before claiming completion.
- Cite jobs with their `shortRef` (`J-xxxxxxxx`), title, company, score, and missing skills/reasons.
- Ask before staging gated actions; execute gated tools only with a user-supplied single-use `confirmationCode`.
- Report `session_needed`, `challenge`, `409 Conflict` (run already active), and errors plainly without secrets.
