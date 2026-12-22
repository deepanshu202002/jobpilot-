# Unsloth Studio (Local) — Setup Notes

> Verified against official Unsloth documentation (`docs.unsloth.ai`): **Unsloth Studio** exposes a local OpenAI-compatible inference API (`/v1/chat/completions` and `/v1/models`). JobPilot uses it strictly for inference (no training or fine-tuning features).

## Setup in JobPilot (`Settings -> LLM Providers & Failover`)
1. Start **Unsloth Studio** locally and load a model.
2. In JobPilot **Settings**, select preset **Unsloth Studio (local)**.
   - **Base URL:** `http://127.0.0.1:8888/v1` (adjust port if your Unsloth Studio instance uses another port such as `8000`).
   - **Model:** Set the exact model `id` returned by `GET /v1/models` (e.g., `unsloth/...`).
   - **API Key (optional):** If Unsloth Studio authentication is enabled, paste your `sk-unsloth-...` token from Unsloth Studio **Settings -> API**.
3. Click **Test Connection** to verify `/v1/models` / chat completion reachability, and optionally enable **Local-Only Mode** so prompts never leave your PC.
