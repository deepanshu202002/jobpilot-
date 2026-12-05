import fs from 'node:fs';
import { z } from 'zod';
import { type ProfileFact, type TailoredContent, profilePreferencesSchema } from '@jobpilot/shared';
import { prefilterJob } from '@jobpilot/matching';
import { validateTailoredContent } from './validator.js';

const evalFixtureSchema = z.object({
  matchingCases: z.array(
    z.object({
      id: z.string(),
      job: z.object({
        title: z.string(),
        location: z.string(),
        remote: z.boolean(),
        salaryText: z.string().nullable(),
        description: z.string(),
      }),
      targetRoles: z.array(z.string()),
      dealBreakers: z.array(z.string()),
      expectedPass: z.boolean(),
    }),
  ),
  groundingCases: z.array(
    z.object({
      id: z.string(),
      facts: z.array(
        z.object({
          id: z.string(),
          kind: z.enum([
            'experience',
            'project',
            'skill',
            'education',
            'achievement',
            'certification',
            'link',
            'other',
          ]),
          text: z.string(),
          structured: z.record(z.string(), z.unknown()).default({}),
        }),
      ),
      content: z.unknown(),
      expectedValid: z.boolean(),
    }),
  ),
});

export interface EvalSuiteResult {
  total: number;
  passed: number;
  failed: number;
  details: Array<{ id: string; ok: boolean; note: string }>;
}

export async function runEvalSuite(fixturePath: string): Promise<EvalSuiteResult> {
  const raw = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as unknown;
  const parsed = evalFixtureSchema.parse(raw);

  const details: EvalSuiteResult['details'] = [];

  for (const mc of parsed.matchingCases) {
    const prefs = profilePreferencesSchema.parse({
      targetRoles: mc.targetRoles,
      dealBreakers: mc.dealBreakers,
    });
    const res = await prefilterJob(mc.job, prefs, []);
    const ok = res.pass === mc.expectedPass;
    details.push({
      id: `matching:${mc.id}`,
      ok,
      note: ok ? `pass=${res.pass}` : `expected pass=${mc.expectedPass}, got ${res.pass}`,
    });
  }

  for (const gc of parsed.groundingCases) {
    const facts: ProfileFact[] = gc.facts.map((f) => ({
      ...f,
      sourceResumeId: null,
      createdAt: '2026-01-01T00:00:00.000Z',
    }));
    const res = validateTailoredContent(gc.content as TailoredContent, facts, {
      company: 'Acme AI',
      title: 'AI Engineer',
    });
    const ok = res.valid === gc.expectedValid;
    details.push({
      id: `grounding:${gc.id}`,
      ok,
      note: ok
        ? `valid=${res.valid}`
        : `expected valid=${gc.expectedValid}, violations=${res.violations.join('; ')}`,
    });
  }

  const passed = details.filter((d) => d.ok).length;
  return {
    total: details.length,
    passed,
    failed: details.length - passed,
    details,
  };
}
