import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MAX_SKILL_FILE_BYTES = 64 * 1024;

export interface DiscoveredSkill {
  name: string;
  description: string;
  filePath: string;
}

export function resolveSkillsRoots(explicitDir?: string): string[] {
  const candidates: string[] = [];
  if (explicitDir && explicitDir.trim()) {
    candidates.push(explicitDir.trim());
    return candidates;
  }
  if (process.env.JOBPILOT_SKILLS_DIR) {
    candidates.push(process.env.JOBPILOT_SKILLS_DIR);
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  candidates.push(
    path.resolve(here, '../../../skills'),
    path.resolve(here, '../../skills'),
    path.resolve(here, '../skills'),
  );
  const dirs: string[] = [];
  for (const dir of candidates) {
    try {
      const st = fs.lstatSync(dir);
      if (!st.isSymbolicLink() && st.isDirectory() && !dirs.includes(dir)) {
        dirs.push(dir);
      }
    } catch {
      // candidate absent
    }
  }
  return dirs;
}

export function resolveSkillsRoot(explicitDir?: string): string | null {
  return resolveSkillsRoots(explicitDir)[0] ?? null;
}

function parseYamlFrontmatter(raw: string): { name?: string; description?: string } | null {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return null;
  const block = match[1] ?? '';
  let name: string | undefined;
  let description: string | undefined;
  for (const line of block.split(/\r?\n/)) {
    const m = line.match(/^(name|description)\s*:\s*(.+)$/i);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const val = m[2]!.trim().replace(/^["']|["']$/g, '');
    if (key === 'name' && val) name = val;
    if (key === 'description' && val) description = val;
  }
  return { name, description };
}

export function scanSkillsCatalog(rootDir?: string | null): DiscoveredSkill[] {
  const roots = rootDir ? [rootDir] : resolveSkillsRoots();
  if (roots.length === 0) return [];

  const seen = new Set<string>();
  const skills: DiscoveredSkill[] = [];

  for (const root of roots) {
    let entries: fs.Dirent[];
    try {
      const rootStat = fs.lstatSync(root);
      if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) continue;
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink() || !entry.isDirectory()) continue;
      const skillFile = path.join(root, entry.name, 'SKILL.md');
      try {
        const st = fs.lstatSync(skillFile);
        if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_SKILL_FILE_BYTES) continue;
        const raw = fs.readFileSync(skillFile, 'utf8');
        const fm = parseYamlFrontmatter(raw);
        const description = fm?.description?.trim();
        if (!description) continue;
        const name = (fm?.name?.trim() || entry.name).trim();
        const key = name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        skills.push({ name, description, filePath: skillFile });
      } catch {
        // skip invalid skill entry
      }
    }
  }

  return skills.sort((a, b) => a.name.localeCompare(b.name));
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function formatAvailableSkillsIndex(skills: readonly DiscoveredSkill[]): string {
  if (skills.length === 0) return '';
  const lines = [
    'Specialized playbooks are listed below. When a task matches one, call load_skill(name) to read its exact instructions:',
    '<available_skills>',
  ];
  for (const s of skills) {
    lines.push(
      '  <skill>',
      `    <name>${escapeXml(s.name)}</name>`,
      `    <description>${escapeXml(s.description)}</description>`,
      '  </skill>',
    );
  }
  lines.push('</available_skills>');
  return lines.join('\n');
}

export function loadSkillByName(
  name: string,
  rootDir?: string | null,
): { ok: true; name: string; content: string } | { ok: false; error: string } {
  const catalog = scanSkillsCatalog(rootDir);
  const needle = name.trim().toLowerCase();
  const hit = catalog.find((s) => s.name.toLowerCase() === needle);
  if (!hit) {
    const available = catalog.map((s) => s.name).join(', ') || 'none';
    return { ok: false, error: `No skill named "${name}". Available skills: ${available}.` };
  }
  const st = fs.lstatSync(hit.filePath);
  if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_SKILL_FILE_BYTES) {
    return { ok: false, error: `Skill "${hit.name}" is unavailable or exceeds size limit.` };
  }
  return { ok: true, name: hit.name, content: fs.readFileSync(hit.filePath, 'utf8') };
}
