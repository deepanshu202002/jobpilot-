import { describe, expect, it } from 'vitest';
import { buildCli } from './index.js';

describe('@jobpilot/cli', () => {
  it('registers all required subcommands', () => {
    const cli = buildCli();
    const names = cli.commands.map((c) => c.name());
    expect(names).toEqual(
      expect.arrayContaining([
        'init',
        'start',
        'doctor',
        'backup',
        'reset-passcode',
        'export-data',
        'run-once',
        'eval',
      ]),
    );
  });
});
