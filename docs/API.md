# jobpilot REST & SSE API

All endpoints live under `/api`, accept/return JSON (except `/resumes` multipart upload and `/outputs/*` binary files), validate payloads with Zod, and return errors in the envelope:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Human-readable message",
    "details": {}
  }
}
```

Every route except `POST /api/auth/login` and `GET /api/health` requires an authenticated `jobpilot_session` httpOnly cookie.

## Authentication & Setup

- `POST /api/auth/login` — `{ passcode }` -> sets `jobpilot_session` cookie (rate-limited).
- `POST /api/auth/logout` — clears session.
- `GET /api/auth/me` — returns `{ authenticated, expiresAt }`.
- `GET /api/setup/status` — returns wizard completion and per-step readiness flags.
- `POST /api/setup/complete` — marks onboarding complete.

## Providers

- `GET /api/providers` — list configured providers (API keys never returned).
- `PUT /api/providers` — create/update provider and encrypt `apiKey` at rest.
- `POST /api/providers/:id/test` — test connectivity + return latency & fix hint.
- `GET /api/providers/usage?day=YYYY-MM-DD` — daily request/token/error counters.

## Profile, Resumes & Facts

- `GET /api/profile`, `PUT /api/profile`
- `GET /api/preferences`, `PUT /api/preferences`
- `GET /api/resumes`, `POST /api/resumes` (multipart `file` + `roleTag`), `PATCH /api/resumes/:id`, `DELETE /api/resumes/:id`, `POST /api/resumes/:id/reparse`
- `GET /api/facts?kind=...`, `POST /api/facts`, `PATCH /api/facts/:id`, `DELETE /api/facts/:id`

## Jobs, Sources, Tailoring & Approvals

- `GET /api/sources`, `PUT /api/sources/config`
- `GET /api/jobs?status=&source=&minScore=&search=&sortBy=&sortDir=&page=&pageSize=`
- `GET /api/jobs/:id`
- `POST /api/jobs/:id/score`, `POST /api/jobs/:id/tailor`, `POST /api/jobs/:id/skip`, `POST /api/jobs/:id/request-approval`, `POST /api/jobs/:id/apply`
- `GET /api/outputs/:kind/:filename` (`kind`: `pdfs` | `screenshots`)
- `GET /api/approvals?status=`, `POST /api/approvals/:id/decide` (`{ decision: "approved" | "skipped" }`)

## Applications, Answer Bank, Mail & Outreach

- `GET /api/applications`, `GET /api/applications/:id`
- `GET /api/answers`, `POST /api/answers`, `PATCH /api/answers/:id`, `DELETE /api/answers/:id`
- `GET/POST/PATCH/DELETE /api/templates`
- `GET /api/outreach`, `POST /api/jobs/:id/outreach`, `POST /api/outreach/:id/decide`
- `GET /api/emails`, `POST /api/emails/sync`

## Connections & Plugins

- `GET /api/connections`
- `POST /api/connections/telegram/link`
- `POST /api/connections/gmail/test`
- `POST /api/connections/browser/open-login`
- `PUT /api/connections/linkedin`
- `PUT /api/connections/plugins`

## Operations & Lifecycle

- `POST /api/runs`, `GET /api/runs`, `GET /api/runs/:id`
- `GET /api/events` (SSE stream: `run.started`, `run.log`, `run.finished`, `approval.requested`, `approval.decided`, `job.updated`, `application.updated`, `provider.alert`)
- `GET /api/audit`, `GET /api/health`, `GET /api/metrics`
- `POST /api/data/export`, `POST /api/data/wipe`
