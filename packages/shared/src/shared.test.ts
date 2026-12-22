import { describe, expect, it } from 'vitest';
import {
  PROVIDER_PRESETS,
  ValidationError,
  inferJobExperienceMeta,
  matchesExperienceFilter,
  matchesLocationFilter,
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
    expect(prefs.scoreThreshold).toBe(75);
  });

  it('includes Ollama as local default provider preset', () => {
    const ollama = PROVIDER_PRESETS.find((p) => p.id === 'ollama');
    expect(ollama).toBeDefined();
    expect(ollama?.isLocal).toBe(true);
    expect(ollama?.requiresApiKey).toBe(false);

    const unsloth = PROVIDER_PRESETS.find((p) => p.id === 'unsloth');
    expect(unsloth).toBeDefined();
    expect(unsloth?.name).toBe('Unsloth Studio (local)');
    expect(unsloth?.isLocal).toBe(true);
    expect(unsloth?.defaultBaseUrl).toBe('http://127.0.0.1:8888/v1');
  });

  it('matches country aliases like India to Hyderabad and Chennai across location filters', () => {
    expect(matchesLocationFilter('Hyderabad, Telangana', false, 'India')).toBe(true);
    expect(matchesLocationFilter('Chennai', false, 'India')).toBe(true);
    expect(matchesLocationFilter('San Francisco, CA', false, 'India')).toBe(false);
    expect(matchesLocationFilter('Chennai', false, 'Bengaluru, Chennai')).toBe(true);
  });

  it('infers job experience ranges and filters jobs by experience brackets', () => {
    const fresherMeta = inferJobExperienceMeta({
      title: 'Graduate Software Engineer',
      description: 'Freshers welcome. 0-1 years of experience building React apps.',
    });
    expect(fresherMeta.minYears).toBe(0);
    expect(fresherMeta.maxYears).toBe(1);
    expect(matchesExperienceFilter(fresherMeta, { expRange: 'fresher' })).toBe(true);
    expect(matchesExperienceFilter(fresherMeta, { expRange: '0_1' })).toBe(true);
    expect(matchesExperienceFilter(fresherMeta, { expRange: '3_5' })).toBe(false);

    const midMeta = inferJobExperienceMeta({
      title: 'Backend Engineer',
      description: 'Requires 3-5 years of experience in Node.js and PostgreSQL.',
    });
    expect(matchesExperienceFilter(midMeta, { expRange: '3_5' })).toBe(true);
    expect(matchesExperienceFilter(midMeta, { expRange: '0_1' })).toBe(false);
    expect(matchesExperienceFilter(midMeta, { maxExpYears: 2 })).toBe(false);
    expect(matchesExperienceFilter(midMeta, { maxExpYears: 4 })).toBe(true);

    const seniorOpenMeta = inferJobExperienceMeta({
      title: 'Senior Platform Engineer',
      description: '5+ years of distributed systems experience required.',
    });
    expect(matchesExperienceFilter(seniorOpenMeta, { expRange: '5_8' })).toBe(true);
    expect(matchesExperienceFilter(seniorOpenMeta, { expRange: '1_3' })).toBe(false);

    const unspecifiedMeta = inferJobExperienceMeta({
      title: 'Software Developer',
      description: 'Build web products with a collaborative engineering team.',
    });
    expect(matchesExperienceFilter(unspecifiedMeta, { expRange: 'unspecified' })).toBe(true);
    expect(matchesExperienceFilter(unspecifiedMeta, { expRange: '1_3' })).toBe(false);
  });
});
