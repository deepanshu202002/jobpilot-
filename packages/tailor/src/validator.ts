import type { CompanyContextFact, ProfileFact, TailoredContent } from '@jobpilot/shared';

export interface GroundingValidationResult {
  valid: boolean;
  violations: string[];
  citedFactIds: string[];
  citedCompanyFactIds?: string[];
}

export const STOP_CAPS = new Set([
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
  'But',
  'So',
  'If',
  'We',
  'You',
  'Your',
  'My',
  'Our',
  'It',
  'This',
  'That',
  'These',
  'Those',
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
  'Hi',
  'Thank',
  'Thanks',
  'Please',
  'Looking',
  'Applying',
  'Application',
  'Re',
]);

export function normalizeForMatch(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ');
}

export function extractNumbersAndMetrics(text: string): string[] {
  // Match percentages, currencies, years, and multi-digit numbers (e.g. 42%, $180k, 2024, 15ms)
  const matches = text.match(/[$€£]?\d[\d.,]*[%kKmMbB+]?/g) ?? [];
  return matches.filter((m) => /\d{2,}|[%$€£]/.test(m));
}

export function extractTechAndProperTokens(text: string): string[] {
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

export function hasWholesaleJdOverlap(text: string, jdText?: string, minWords = 12): string | null {
  if (!jdText || jdText.trim().length === 0) return null;
  const normJd = normalizeForMatch(jdText)
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ');
  const words = normalizeForMatch(text)
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
  if (words.length < minWords) return null;
  for (let i = 0; i <= words.length - minWords; i++) {
    const phrase = words.slice(i, i + minWords).join(' ');
    if (phrase.length >= 45 && normJd.includes(phrase)) {
      return phrase;
    }
  }
  return null;
}

export function validateGroundedBlocks(params: {
  blocks: ReadonlyArray<{
    location: string;
    text: string;
    factIds: readonly string[];
    companyFactIds?: readonly string[];
    allowEmptyFactsIfCompanyCited?: boolean;
  }>;
  facts: readonly ProfileFact[];
  companyFacts?: readonly CompanyContextFact[];
  jobContext?: { company?: string; title?: string; jdText?: string; candidateName?: string };
}): GroundingValidationResult {
  const factMap = new Map(params.facts.map((f) => [f.id, f]));
  const companyFactMap = new Map((params.companyFacts ?? []).map((f) => [f.id, f]));
  const allCandidateCorpus = normalizeForMatch(
    params.facts.map((f) => `${f.text} ${JSON.stringify(f.structured)}`).join(' '),
  );
  const violations: string[] = [];
  const citedFactIds = new Set<string>();
  const citedCompanyFactIds = new Set<string>();

  const allowedJobTokens = normalizeForMatch(
    `${params.jobContext?.company ?? ''} ${params.jobContext?.title ?? ''} ${params.jobContext?.candidateName ?? ''}`,
  );

  for (const block of params.blocks) {
    const hasFacts = block.factIds && block.factIds.length > 0;
    const hasCompanyFacts = Boolean(block.companyFactIds && block.companyFactIds.length > 0);
    if (!hasFacts && !(block.allowEmptyFactsIfCompanyCited && hasCompanyFacts)) {
      violations.push(`${block.location}: missing factIds citation`);
      continue;
    }

    const citedFacts: ProfileFact[] = [];
    for (const id of block.factIds) {
      const f = factMap.get(id);
      if (!f) {
        violations.push(`${block.location}: cites unknown factId "${id}"`);
      } else {
        citedFactIds.add(id);
        citedFacts.push(f);
      }
    }

    const citedCoFacts: CompanyContextFact[] = [];
    for (const id of block.companyFactIds ?? []) {
      const cf = companyFactMap.get(id);
      if (!cf) {
        violations.push(`${block.location}: cites unknown companyFactId "${id}"`);
      } else {
        citedCompanyFactIds.add(id);
        citedCoFacts.push(cf);
      }
    }

    if (citedFacts.length === 0 && citedCoFacts.length === 0) continue;

    const combinedCorpus = normalizeForMatch(
      [
        ...citedFacts.map((f) => `${f.text} ${JSON.stringify(f.structured)}`),
        ...citedCoFacts.map((cf) => cf.text),
      ].join(' '),
    );

    for (const num of extractNumbersAndMetrics(block.text)) {
      if (!combinedCorpus.includes(num.toLowerCase())) {
        violations.push(
          `${block.location}: ungrounded metric/number "${num}" not found in cited facts`,
        );
      }
    }

    for (const tok of extractTechAndProperTokens(block.text)) {
      const normTok = tok.toLowerCase();
      if (!combinedCorpus.includes(normTok) && !allowedJobTokens.includes(normTok)) {
        violations.push(
          `${block.location}: ungrounded entity/skill/credential "${tok}" not found in cited facts`,
        );
      }
    }

    // Never claim candidate used company's product unless a candidate fact says so
    if (params.jobContext?.company && params.jobContext.company.trim().length > 2) {
      const co = params.jobContext.company.trim();
      const escapedCo = co.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const productUseRe = new RegExp(
        `\\b(?:used|using|built with|deployed|love using|fan of|customer of)\\s+${escapedCo}\\b`,
        'i',
      );
      if (productUseRe.test(block.text) && !allCandidateCorpus.includes(co.toLowerCase())) {
        violations.push(
          `${block.location}: claims candidate used "${co}" product without a supporting profile fact`,
        );
      }
    }

    const copiedPhrase = hasWholesaleJdOverlap(block.text, params.jobContext?.jdText);
    if (copiedPhrase) {
      violations.push(`${block.location}: copies JD phrase verbatim ("${copiedPhrase}")`);
    }
  }

  return {
    valid: violations.length === 0,
    violations,
    citedFactIds: Array.from(citedFactIds),
    citedCompanyFactIds: Array.from(citedCompanyFactIds),
  };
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
