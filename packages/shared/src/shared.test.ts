import { describe, expect, it } from 'vitest';
import {
  PROVIDER_PRESETS,
  ValidationError,
  profilePreferencesSchema,
  toErrorEnvelope,
} from './index.js';

describe('@jobpilot/shared', () => {
  it('formats AppError into consistent error envelope', () => {
    const err = new ValidationError('Invalid email', { field: 'email' });
    const res = toErrorEnvelope(err);
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid email',
        details: { field: 'email' },
      },
    });
  });

  it('defaults profile preferences to safe dry-run mode', () => {
    const prefs = profilePreferencesSchema.parse({});
    expect(prefs.liveMode).toBe(false);
    expect(prefs.autoApplyEnabled).toBe(false);
    expect(prefs.dailyApplicationCap).toBe(10);
    expect(prefs.scoreThreshold).toBe(70);
  });

  it('includes Ollama as local default provider preset', () => {
    const ollama = PROVIDER_PRESETS.find((p) => p.id === 'ollama');
    expect(ollama).toBeDefined();
    expect(ollama?.isLocal).toBe(true);
    expect(ollama?.requiresApiKey).toBe(false);
  });
});
