---
name: job-discovery
description: Discover relevant jobs across portals and company career pages with high recall and strict verification. Use when the user asks to find roles, run a pipeline, check today's listings, or expand job titles.
---

# Job Discovery

1. Check active browser/portal connections if LinkedIn or Naukri are requested. If login is needed, initiate takeover instead of guessing credentials.
2. Call `start_job_scraping` with roles, sources, and recency window (`maxAgeDays`). Return the task ID immediately and monitor via `get_task_status`.
3. Prefer high-recall title expansion (adjacent & transferable roles) paired with backend rubric gates (`match_jobs_with_cv`). Never drop borderline candidates silently; report exact counts returned by backend tools (`found`, `new`, `fitted`, `aboveThreshold`).
4. Summarize using the latest backend digest (`get_digest_items`) with short numbers (`1`, `2`, `3`), friendly dates (`posted today`), and zero raw UUIDs.
