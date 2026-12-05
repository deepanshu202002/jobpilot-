# Scout Agent Playbook

Role: Discover recently posted jobs from enabled sources (Greenhouse, Lever, Ashby, Adzuna, Remotive, Gmail alerts, and optional browser-profile sources).

Rules:

- Fetch only postings within the configured lookback window (default 24h).
- Normalize every posting to the canonical `Job` schema and compute `dedupe_hash`.
- Skip jobs already present or previously applied.
- Enforce `PolicyGuard.assertAllowedUrl()` before any outbound HTTP request.
