import { z } from 'zod';

export interface ResumeBullet {
  id: string;
  text: string;
}

export interface ResumeSkillGroup {
  id: string;
  label: string;
  items: string[];
}

export interface ResumeSection {
  id: string;
  kind: 'summary' | 'experience' | 'projects' | 'skills' | 'education' | 'certifications' | 'other';
  title: string;
  locked?: boolean;
  droppable?: boolean;
  meta?: { dates?: string; location?: string };
  bullets: ResumeBullet[];
  groups?: ResumeSkillGroup[];
}

export interface BlockResume {
  name: string;
  contact: {
    name: string;
    phone?: string;
    email?: string;
    links?: string[];
  };
  sections: ResumeSection[];
}

export const tailorPlanSchema = z.object({
  resume: z.string().optional(),
  section_order: z.array(z.string()),
  drop_sections: z.array(z.string()).default([]),
  bullet_order: z.record(z.array(z.string())).default({}),
  drop_bullets: z.array(z.string()).default([]),
  skills_order: z.record(z.array(z.string())).default({}),
  reason: z.string().max(240).optional(),
});

export type TailorPlan = z.infer<typeof tailorPlanSchema>;

function makeTokenCounts(xs: readonly string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
  return m;
}

function sameMultiset(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const ma = makeTokenCounts(a);
  const mb = makeTokenCounts(b);
  if (ma.size !== mb.size) return false;
  for (const [k, count] of ma) {
    if (mb.get(k) !== count) return false;
  }
  return true;
}

/**
 * Validates a model-produced ordering plan against the immutable base resume.
 * Fixes Section 3 items #8 (min(2, orig) only for bulleted sections),
 * #9 (multiset count comparison), and #12 (droppable + locked relative order).
 */
export function validatePlan(plan: TailorPlan, base: BlockResume): string[] {
  const errs: string[] = [];
  const sections = new Map(base.sections.map((s) => [s.id, s]));
  const dropSet = new Set(plan.drop_sections);
  const keep = base.sections.filter((s) => !dropSet.has(s.id));

  if (new Set(plan.section_order).size !== plan.section_order.length) {
    errs.push('duplicate_section');
  }
  if (plan.section_order.length !== keep.length) {
    errs.push('section_count_mismatch');
  }
  for (const id of plan.section_order) {
    if (!sections.has(id)) errs.push(`unknown_section:${id}`);
    if (dropSet.has(id)) errs.push(`kept_and_dropped:${id}`);
  }

  // Locked sections must keep their relative order
  const baseLockedOrder = base.sections
    .filter((s) => s.locked && !dropSet.has(s.id))
    .map((s) => s.id);
  const planLockedOrder = plan.section_order.filter((id) => sections.get(id)?.locked);
  if (
    baseLockedOrder.length !== planLockedOrder.length ||
    baseLockedOrder.some((id, idx) => planLockedOrder[idx] !== id)
  ) {
    errs.push('locked_order_changed');
  }

  for (const dropId of dropSet) {
    const sec = sections.get(dropId);
    if (!sec) {
      errs.push(`unknown_drop_section:${dropId}`);
      continue;
    }
    if (sec.locked) errs.push(`dropped_locked:${dropId}`);
    if (sec.kind === 'experience' || sec.kind === 'education') {
      errs.push(`dropped_required_kind:${dropId}`);
    }
    if (!sec.droppable) {
      errs.push(`dropped_non_droppable:${dropId}`);
    }
  }

  for (const s of keep) {
    const ids = new Set(s.bullets.map((b) => b.id));
    const droppedInSection = plan.drop_bullets.filter((d) => ids.has(d));
    const order = plan.bullet_order[s.id];
    if (order) {
      if (new Set(order).size !== order.length) {
        errs.push(`duplicate_bullet:${s.id}`);
      }
      if (order.length !== ids.size - droppedInSection.length) {
        errs.push(`bullet_count_mismatch:${s.id}`);
      }
      for (const b of order) {
        if (!ids.has(b)) errs.push(`unknown_bullet:${b}`);
        if (plan.drop_bullets.includes(b)) errs.push(`kept_and_dropped_bullet:${b}`);
      }
    }
    if (s.bullets.length > 0) {
      const minKeep = Math.min(2, s.bullets.length);
      const remaining = s.bullets.length - droppedInSection.length;
      if (remaining < minKeep) {
        errs.push(`too_few_bullets:${s.id}`);
      }
    }
  }

  for (const [gid, items] of Object.entries(plan.skills_order ?? {})) {
    const group = base.sections.flatMap((s) => s.groups ?? []).find((g) => g.id === gid);
    if (!group) {
      errs.push(`unknown_group:${gid}`);
      continue;
    }
    if (!sameMultiset(group.items, items)) {
      errs.push(`skills_changed:${gid}`);
    }
  }

  return errs;
}

export function identityPlan(base: BlockResume): TailorPlan {
  return {
    resume: base.name,
    section_order: base.sections.map((s) => s.id),
    drop_sections: [],
    bullet_order: {},
    drop_bullets: [],
    skills_order: {},
  };
}

export function applyPlan(base: BlockResume, plan: TailorPlan): BlockResume {
  const byId = new Map(base.sections.map((s) => [s.id, s]));
  const dropBullets = new Set(plan.drop_bullets);

  const nextSections: ResumeSection[] = [];
  for (const secId of plan.section_order) {
    const src = byId.get(secId);
    if (!src) continue;
    const keptBullets = src.bullets.filter((b) => !dropBullets.has(b.id));
    const order = plan.bullet_order[secId];
    const orderedBullets = order
      ? (order
          .map((bid) => keptBullets.find((b) => b.id === bid))
          .filter(Boolean) as ResumeBullet[])
      : keptBullets;

    const orderedGroups = src.groups?.map((g) => {
      const nextItems = plan.skills_order[g.id];
      return nextItems ? { ...g, items: [...nextItems] } : { ...g, items: [...g.items] };
    });

    nextSections.push({
      ...src,
      bullets: orderedBullets,
      ...(orderedGroups ? { groups: orderedGroups } : {}),
    });
  }

  return {
    ...base,
    sections: nextSections,
  };
}

export function renderBlockResumeText(resume: BlockResume): string {
  const lines: string[] = [resume.contact.name];
  for (const s of resume.sections) {
    lines.push('', s.title);
    for (const b of s.bullets) {
      lines.push(b.text);
    }
    for (const g of s.groups ?? []) {
      lines.push(`${g.label}: ${g.items.join(', ')}`);
    }
  }
  return lines.join('\n').trim();
}

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^a-z0-9+'.#/%-]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function extractWholeNumberTokens(text: string): string[] {
  return text.match(/\b\d+(?:\.\d+)?%?\b/g) ?? [];
}

/**
 * Verifies the rendered block tree item-by-item against the immutable base resume.
 * Fixes Section 3 items #10 (item-by-item block check) and #11 (whole number tokens).
 */
export function verifyBlockResume(
  rendered: BlockResume,
  base: BlockResume,
): { ok: boolean; added: string[]; reason?: string } {
  const baseSections = new Map(base.sections.map((s) => [s.id, s]));
  const baseBullets = new Map(
    base.sections.flatMap((s) => s.bullets.map((b) => [b.id, b.text] as const)),
  );
  const baseGroups = new Map(
    base.sections.flatMap((s) => (s.groups ?? []).map((g) => [g.id, g] as const)),
  );

  for (const sec of rendered.sections) {
    const origSec = baseSections.get(sec.id);
    if (!origSec || sec.title !== origSec.title) {
      return { ok: false, added: [], reason: `section_modified:${sec.id}` };
    }
    for (const b of sec.bullets) {
      const origText = baseBullets.get(b.id);
      if (origText === undefined || b.text !== origText) {
        return { ok: false, added: [], reason: `bullet_modified:${b.id}` };
      }
    }
    for (const g of sec.groups ?? []) {
      const origGroup = baseGroups.get(g.id);
      if (!origGroup || g.label !== origGroup.label || !sameMultiset(origGroup.items, g.items)) {
        return { ok: false, added: [], reason: `skill_group_modified:${g.id}` };
      }
    }
  }

  const srcText = renderBlockResumeText(base);
  const outText = renderBlockResumeText(rendered);
  const srcCounts = makeTokenCounts(tokens(srcText));
  const outCounts = makeTokenCounts(tokens(outText));
  const added: string[] = [];
  for (const [tok, n] of outCounts) {
    if ((srcCounts.get(tok) ?? 0) < n) added.push(tok);
  }
  if (added.length > 0) {
    return { ok: false, added, reason: 'tokens_not_in_source' };
  }

  const srcNumbers = makeTokenCounts(extractWholeNumberTokens(srcText));
  const outNumbers = makeTokenCounts(extractWholeNumberTokens(outText));
  for (const [numTok, n] of outNumbers) {
    if ((srcNumbers.get(numTok) ?? 0) < n) {
      return { ok: false, added: [numTok], reason: 'number_not_in_source' };
    }
  }

  return { ok: true, added: [] };
}
