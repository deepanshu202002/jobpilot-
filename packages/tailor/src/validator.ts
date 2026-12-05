import type { ProfileFact, TailoredContent } from '@jobpilot/shared';

export interface GroundingValidationResult {
  valid: boolean;
  violations: string[];
  citedFactIds: string[];
}

const STOP_CAPS = new Set([
  'I',
  'The',
  'A',
  'An',
  'In',
  'On',
  'At',
  'To',
  'For',
  'With',
  'By',
  'From',
  'As',
  'Of',
  'And',
  'Or',
  'Led',
  'Built',
  'Designed',
  'Developed',
  'Managed',
  'Created',
  'Implemented',
  'Engineered',
  'Reduced',
  'Improved',
  'Increased',
  'Delivered',
  'Architected',
  'Dear',
  'Hiring',
  'Team',
  'Manager',
  'Sincerely',
  'Best',
  'Regards',
  'Hello',
]);

function normalizeForMatch(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ');
}

function extractNumbersAndMetrics(text: string): string[] {
  // Match percentages, currencies, years, and multi-digit numbers (e.g. 42%, $180k, 2024, 15ms)
  const matches = text.match(/[$€£]?\d[\d.,]*[%kKmMbB+]?/g) ?? [];
  return matches.filter((m) => /\d{2,}|[%$€£]/.test(m));
}

function extractTechAndProperTokens(text: string): string[] {
  const results: string[] = [];
  const regex = /\b([A-Z][A-Za-z0-9.+#/-]{1,})\b/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const tok = match[1]!;
    if (STOP_CAPS.has(tok)) continue;

    // Check if token is at the start of a sentence
    const prefix = text.slice(0, match.index).trimEnd();
    const atSentenceStart = prefix.length === 0 || /[.!?]\s*$/.test(prefix + ' ');
    const isAcronymOrMixedCase = /[A-Z]{2,}|[a-z][A-Z]|[0-9.+#/]/.test(tok);

    if (atSentenceStart && !isAcronymOrMixedCase) {
      continue;
    }
    results.push(tok);
  }
  return results;
}

export function validateTailoredContent(
  content: TailoredContent,
  facts: readonly ProfileFact[],
  jobContext?: { company?: string; title?: string },
): GroundingValidationResult {
  const factMap = new Map(facts.map((f) => [f.id, f]));
  const violations: string[] = [];
  const citedSet = new Set<string>();

  const allowedJobTokens = normalizeForMatch(
    `${jobContext?.company ?? ''} ${jobContext?.title ?? ''}`,
  );

  const checkItem = (
    location: string,
    text: string,
    factIds: readonly string[],
    allowJobContextTokens = false,
  ) => {
    if (!factIds || factIds.length === 0) {
      violations.push(`${location}: missing factIds citation`);
      return;
    }

    const citedFacts: ProfileFact[] = [];
    for (const id of factIds) {
      const fact = factMap.get(id);
      if (!fact) {
        violations.push(`${location}: cites unknown factId "${id}"`);
      } else {
        citedSet.add(id);
        citedFacts.push(fact);
      }
    }
    if (citedFacts.length === 0) return;

    const combinedFactCorpus = normalizeForMatch(
      citedFacts.map((f) => `${f.text} ${JSON.stringify(f.structured)}`).join(' '),
    );

    // Check numbers/metrics/dates
    for (const num of extractNumbersAndMetrics(text)) {
      const normNum = num.toLowerCase();
      if (!combinedFactCorpus.includes(normNum)) {
        violations.push(`${location}: ungrounded metric/number "${num}" not found in cited facts`);
      }
    }

    // Check proper nouns / technologies / credentials
    for (const tok of extractTechAndProperTokens(text)) {
      const normTok = tok.toLowerCase();
      const inFacts = combinedFactCorpus.includes(normTok);
      const inJobCtx = allowJobContextTokens && allowedJobTokens.includes(normTok);
      if (!inFacts && !inJobCtx) {
        violations.push(
          `${location}: ungrounded entity/skill/credential "${tok}" not found in cited facts`,
        );
      }
    }
  };

  content.summary.forEach((item, idx) => checkItem(`summary[${idx}]`, item.text, item.factIds));
  content.skills.forEach((item, idx) => checkItem(`skills[${idx}]`, item.text, item.factIds));
  content.education.forEach((item, idx) => checkItem(`education[${idx}]`, item.text, item.factIds));

  content.experience.forEach((exp, idx) => {
    const fact = factMap.get(exp.factId);
    if (!fact) {
      violations.push(`experience[${idx}]: cites unknown experience factId "${exp.factId}"`);
    } else {
      citedSet.add(exp.factId);
      const corpus = normalizeForMatch(`${fact.text} ${JSON.stringify(fact.structured)}`);
      if (!corpus.includes(normalizeForMatch(exp.company))) {
        violations.push(
          `experience[${idx}]: employer "${exp.company}" not grounded in fact "${exp.factId}"`,
        );
      }
      if (!corpus.includes(normalizeForMatch(exp.title))) {
        violations.push(
          `experience[${idx}]: title "${exp.title}" not grounded in fact "${exp.factId}"`,
        );
      }
    }
    exp.bullets.forEach((b, bIdx) =>
      checkItem(`experience[${idx}].bullets[${bIdx}]`, b.text, b.factIds),
    );
  });

  content.projects.forEach((proj, idx) => {
    const fact = factMap.get(proj.factId);
    if (!fact) {
      violations.push(`projects[${idx}]: cites unknown project factId "${proj.factId}"`);
    } else {
      citedSet.add(proj.factId);
      const corpus = normalizeForMatch(`${fact.text} ${JSON.stringify(fact.structured)}`);
      if (!corpus.includes(normalizeForMatch(proj.name))) {
        violations.push(
          `projects[${idx}]: project name "${proj.name}" not grounded in fact "${proj.factId}"`,
        );
      }
    }
    proj.bullets.forEach((b, bIdx) =>
      checkItem(`projects[${idx}].bullets[${bIdx}]`, b.text, b.factIds),
    );
  });

  content.coverLetterParagraphs.forEach((para, idx) =>
    checkItem(`coverLetter[${idx}]`, para.text, para.factIds, true),
  );

  return {
    valid: violations.length === 0,
    violations,
    citedFactIds: Array.from(citedSet),
  };
}
