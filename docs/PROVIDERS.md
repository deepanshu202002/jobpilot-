# LLM Providers Guide

`jobpilot` uses a single OpenAI-compatible client (`packages/llm`) with ordered priority failover and editable rate/daily limit hints.

| Provider               | Default Base URL                                           | Default Model                            | Privacy Note                                    |
| ---------------------- | ---------------------------------------------------------- | ---------------------------------------- | ----------------------------------------------- |
| **Ollama (Default)**   | `http://127.0.0.1:11434/v1`                                | `llama3.1:8b` / `nomic-embed-text`       | 100% local & private                            |
| **Groq**               | `https://api.groq.com/openai/v1`                           | `llama-3.3-70b-versatile`                | Cloud free tier; check retention policy         |
| **OpenRouter (:free)** | `https://openrouter.ai/api/v1`                             | `meta-llama/llama-3.3-70b-instruct:free` | Some `:free` models log prompts for improvement |
| **NVIDIA NIM**         | `https://integrate.api.nvidia.com/v1`                      | `meta/llama-3.1-70b-instruct`            | Trial developer credits                         |
| **Google Gemini**      | `https://generativelanguage.googleapis.com/v1beta/openai/` | `gemini-2.5-flash`                       | AI Studio free tier may log prompts             |
| **OpenAI**             | `https://api.openai.com/v1`                                | `gpt-4o-mini`                            | Paid API key                                    |
| **Anthropic Claude**   | `https://api.anthropic.com/v1`                             | `claude-3-5-sonnet-latest`               | Paid API key                                    |

## Local-Only Mode

Enable **Local-Only Mode** in Settings (or Setup Wizard) to block all cloud providers and guarantee resumes and JDs never leave your machine.
