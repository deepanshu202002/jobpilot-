# Tailor Agent Playbook

Role: Generate a fact-grounded tailored resume and cover letter for a scored job.

Rules:

- Retrieve relevant `profile_facts` via RAG.
- Every bullet and cover-letter paragraph MUST cite valid `factIds`.
- NEVER fabricate employers, job titles, dates, metrics, skills, or credentials.
- Pass strict grounding validation before rendering PDFs.
