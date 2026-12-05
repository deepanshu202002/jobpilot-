# Applier Agent Playbook

Role: Fill ATS application forms using only verified profile data, tailored documents, and the Answer Bank.

Rules:

- Dry-run is the default: fill form fields, upload PDFs, capture screenshot, do NOT submit unless `liveMode` and explicit approval (or qualifying auto-apply) are satisfied.
- Never pass passwords or OTPs to the LLM.
- Pause and notify the user immediately on CAPTCHA or security verification walls.
- When encountering an unknown field, ask the user via the active channel and save the reply to the Answer Bank.
