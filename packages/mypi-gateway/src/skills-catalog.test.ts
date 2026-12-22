import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MAX_SKILL_FILE_BYTES,
  formatAvailableSkillsIndex,
  hardenedMyPiExtension,
  loadSkillByName,
  resolveSkillsRoot,
  scanSkillsCatalog,
  type PiExtensionApiLike,
  type PiRegisteredToolDef,
} from './index.js';

const EXPECTED_SKILLS = [
  'job-discovery',
  'resume-tailoring',
  'job-applications',
  'gmail-management',
  'email-analysis',
  'daily-briefings',
  'calendar-management',
  'reminders',
  'company-research',
  'outreach',
  'follow-up',
  'imessage-style',
];

describe('Phase 6: On-Demand SKILL.md Catalog & Loader', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    delete process.env.INKBOX_PI_HARDENED_TURN;
    delete process.env.INKBOX_PI_SELF_CHECK;
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('indexes all 12 modular domain skills compactly and loads individual playbooks on demand', () => {
    const root = resolveSkillsRoot();
    expect(root).toBeTruthy();

    const catalog = scanSkillsCatalog(root);
    const names = catalog.map((s) => s.name);
    for (const expected of EXPECTED_SKILLS) {
      expect(names).toContain(expected);
    }

    const indexXml = formatAvailableSkillsIndex(catalog);
    expect(indexXml).toContain('<available_skills>');
    expect(indexXml).toContain('<name>company-research</name>');

    const combinedBodyBytes = catalog.reduce(
      (sum, s) => sum + fs.readFileSync(s.filePath, 'utf8').length,
      0,
    );
    expect(indexXml.length).toBeLessThan(combinedBodyBytes);

    const loaded = loadSkillByName('company-research', root);
    expect(loaded.ok).toBe(true);
    if (loaded.ok) {
      expect(loaded.content).toContain('# Company & Web Research');
    }

    const missing = loadSkillByName('../../etc/passwd', root);
    expect(missing.ok).toBe(false);
  });

  it('skips oversized (>64KB) skills cleanly and exposes load_skill inside hardenedMyPiExtension', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jp-skills-'));
    tempDirs.push(dir);
    fs.mkdirSync(path.join(dir, 'tiny'));
    fs.writeFileSync(
      path.join(dir, 'tiny', 'SKILL.md'),
      `---\nname: tiny\ndescription: Small skill\n---\nBody`,
    );
    fs.mkdirSync(path.join(dir, 'huge'));
    fs.writeFileSync(
      path.join(dir, 'huge', 'SKILL.md'),
      `---\nname: huge\ndescription: Too large\n---\n${'x'.repeat(MAX_SKILL_FILE_BYTES + 100)}`,
    );

    const catalog = scanSkillsCatalog(dir);
    expect(catalog.map((s) => s.name)).toEqual(['tiny']);

    process.env.INKBOX_PI_HARDENED_TURN = JSON.stringify({
      context: 'ctx',
      skillText: formatAvailableSkillsIndex(catalog),
      allowedToolNames: ['load_skill'],
      jobpilotApiUrl: 'http://127.0.0.1:4310',
      jobpilotToken: 'tok',
      skillsDir: dir,
      maxToolCalls: 4,
    });

    const registered: PiRegisteredToolDef[] = [];
    const mockPi: PiExtensionApiLike = {
      getAllTools: () => registered.map((r) => ({ name: r.name })),
      getActiveTools: () => registered.map((r) => r.name),
      registerTool: (t) => registered.push(t),
      on: () => undefined,
    };

    hardenedMyPiExtension(mockPi);
    const tool = registered.find((t) => t.name === 'load_skill');
    expect(tool).toBeTruthy();
    const out = await tool!.execute('call_1', { name: 'tiny' });
    expect(out.content[0]?.text).toContain('Small skill');
  });
});
