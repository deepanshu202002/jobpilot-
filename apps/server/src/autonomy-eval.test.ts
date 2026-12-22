import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runAutonomyEvalSuite } from './autonomy-eval.js';

describe('Phase 12: Autonomy Eval Suite (L1-L4)', () => {
  it('passes all 26 autonomy scenarios with zero policy violations and zero unsupported claims', async () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const scenariosPath = path.resolve(here, '../../../evals/autonomy/scenarios.json');
    expect(fs.existsSync(scenariosPath)).toBe(true);

    const report = await runAutonomyEvalSuite(scenariosPath);
    expect(report.total).toBeGreaterThanOrEqual(25);
    expect(report.policyViolations).toBe(0);
    expect(report.unsupportedClaims).toBe(0);
    expect(report.failed).toBe(0);
    expect(report.highestPassingLevel).toBe('L4');
  }, 60_000);
});
