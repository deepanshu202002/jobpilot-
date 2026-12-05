import { describe, expect, it } from 'vitest';
import { profilePreferencesSchema, type Resume } from '@jobpilot/shared';
import { prefilterJob, selectBestResume } from './index.js';

describe('@jobpilot/matching', () => {
  it('flags deal-breakers and non-remote mismatches in prefilter', async () => {
    const prefs = profilePreferencesSchema.parse({
      targetRoles: ['AI Engineer'],
      remotePreference: 'remote_only',
      dealBreakers: ['security clearance'],
    });

    const bad = await prefilterJob(
      {
        title: 'AI Engineer',
        location: 'Washington DC',
        remote: false,
        salaryText: null,
        description: 'Requires active Top Secret security clearance.',
      },
      prefs,
      [],
    );
    expect(bad.pass).toBe(false);
    expect(bad.hardMismatches.length).toBeGreaterThanOrEqual(2);
  });

  it('selects best resume matching role tag', async () => {
    const resumes: Resume[] = [
      {
        id: 'r1',
        roleTag: 'Product Manager',
        label: 'PM Resume',
        filename: 'pm.pdf',
        filePath: '/tmp/pm.pdf',
        parsed: null,
        isDefault: true,
        createdAt: new Date().toISOString(),
      },
      {
        id: 'r2',
        roleTag: 'ML Engineer',
        label: 'ML Resume',
        filename: 'ml.pdf',
        filePath: '/tmp/ml.pdf',
        parsed: null,
        isDefault: false,
        createdAt: new Date().toISOString(),
      },
    ];

    const pick = await selectBestResume(
      { title: 'Senior ML Engineer', description: 'Train LLM models' },
      resumes,
    );
    expect(pick.resume?.id).toBe('r2');
  });
});
