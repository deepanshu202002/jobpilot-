---
name: resume-tailoring
description: Select and tailor the best CV variant for a job while preserving strict fact grounding. Use when tailoring resumes or cover letters, explaining skill alignment, or checking missing requirements.
---

# Resume Tailoring

1. Inspect the job match rubric and extracted requirements via `get_job` and `explain_job_match`.
2. Verify whether the job passes hard gates before tailoring; warn clearly if experience/seniority mismatches exist.
3. Run `tailor_documents` using short digest ref or job ID. Never invent experience, numbers, company projects, or dates—every claim must pass JobPilot's `GroundingValidator` citing real `profile_facts`.
4. If the candidate lacks a required skill, highlight truthful transferable experience rather than fabricating the missing keyword.
5. For adding new resume facts, use `stage_candidate_fact` and ask the user to confirm in plain language (no confirmation codes); never alter confirmed `profile_facts` automatically.
