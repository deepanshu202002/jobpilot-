# Troubleshooting

## Ollama Not Reachable

- Start Ollama: `ollama serve`
- Pull required models:
  ```bash
  ollama pull llama3.1:8b
  ollama pull nomic-embed-text
  ```
- Verify with `node apps/cli/dist/index.js doctor`.

## Playwright Browser Not Installed

If PDF rendering or the applier reports missing Chromium:

```bash
pnpm --filter @jobpilot/apply exec playwright install chromium
```

## Forgot Dashboard Passcode

Rotate your local passcode and revoke existing sessions:

```bash
node apps/cli/dist/index.js reset-passcode
```

## Gmail IMAP Authentication Failed

- Enable IMAP in Gmail settings.
- Enable 2-Step Verification on your Google account and create an **App Password** (16 characters). Regular Google account passwords are rejected by Gmail IMAP.

## Scanned PDF Resume Rejected

`jobpilot` rejects image-only/scanned PDFs (`UNPARSEABLE_RESUME`). Export your resume as a text-selectable PDF or upload a `.docx` file.
