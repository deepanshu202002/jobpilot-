import { PolicyViolationError } from '@jobpilot/shared';

export interface ResumeSectionBlock {
  heading: string;
  lines: string[];
  rawBlock: string;
}

export interface ParsedResumeSections {
  headerLines: string[];
  sections: ResumeSectionBlock[];
}

const SECTION_HEADING_REGEX =
  /^(?:summary|professional\s+summary|objective|profile|skills|technical\s+skills|core\s+competencies|experience|work\s+experience|professional\s+experience|internships?|projects|key\s+projects|academic\s+projects|education|certifications?|achievements?|awards?|publications?|leadership|extracurriculars?)\s*:?$/i;

function isSectionHeading(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 60) return false;
  return SECTION_HEADING_REGEX.test(trimmed);
}

/**
 * Parses plain-text resume into a fixed top header and reorderable sections.
 */
export function parseResumeSections(rawText: string): ParsedResumeSections {
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  const headerLines: string[] = [];
  const sections: ResumeSectionBlock[] = [];
  let current: ResumeSectionBlock | null = null;

  for (const line of lines) {
    if (isSectionHeading(line)) {
      if (current) {
        current.rawBlock = current.lines.join('\n').trimEnd();
        sections.push(current);
      }
      current = {
        heading: line.trim(),
        lines: [line],
        rawBlock: '',
      };
    } else if (current) {
      current.lines.push(line);
    } else {
      headerLines.push(line);
    }
  }

  if (current) {
    current.rawBlock = current.lines.join('\n').trimEnd();
    sections.push(current);
  }

  return { headerLines, sections };
}

function tokenizeWordsAndNumbers(text: string): string[] {
  return text
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
}

function normalizeSortedLines(text: string): string[] {
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
}

/**
 * Code-enforced invariant: a reordered resume must contain the exact same
 * lines, words, and numbers as the original resume, apart from section order.
 */
export function assertIdenticalResumeText(originalText: string, reorderedText: string): void {
  const origLines = normalizeSortedLines(originalText);
  const nextLines = normalizeSortedLines(reorderedText);
  if (origLines.length !== nextLines.length) {
    throw new PolicyViolationError(
      `Reordered resume changed line count (${origLines.length} -> ${nextLines.length}); zero text changes allowed.`,
      { reason: 'resume_text_modified' },
    );
  }
  for (let i = 0; i < origLines.length; i += 1) {
    if (origLines[i] !== nextLines[i]) {
      throw new PolicyViolationError(
        'Reordered resume altered text or numbers; only section reordering is permitted.',
        { reason: 'resume_text_modified' },
      );
    }
  }

  const origTokens = tokenizeWordsAndNumbers(originalText);
  const nextTokens = tokenizeWordsAndNumbers(reorderedText);
  if (
    origTokens.length !== nextTokens.length ||
    origTokens.some((tok, idx) => tok !== nextTokens[idx])
  ) {
    throw new PolicyViolationError(
      'Reordered resume altered words or numbers; only section reordering is permitted.',
      { reason: 'resume_text_modified' },
    );
  }
}

function scoreSectionAgainstJd(sectionText: string, jdTokens: Set<string>): number {
  const tokens = sectionText
    .toLowerCase()
    .replace(/[^a-z0-9+.#\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  let hits = 0;
  const seen = new Set<string>();
  for (const t of tokens) {
    if (jdTokens.has(t) && !seen.has(t)) {
      seen.add(t);
      hits += 1;
    }
  }
  return hits;
}

/**
 * Reorders resume sections to prioritize sections matching the job description,
 * without adding, removing, or modifying any word, number, or line.
 */
export function reorderResumeSectionsForJob(
  originalText: string,
  jobDescriptionText: string,
): { reorderedText: string; sectionOrder: string[] } {
  const parsed = parseResumeSections(originalText);
  if (parsed.sections.length <= 1) {
    assertIdenticalResumeText(originalText, originalText);
    return {
      reorderedText: originalText,
      sectionOrder: parsed.sections.map((s) => s.heading),
    };
  }

  const jdTokens = new Set(
    jobDescriptionText
      .toLowerCase()
      .replace(/[^a-z0-9+.#\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 2),
  );

  const scored = parsed.sections.map((section, idx) => ({
    section,
    idx,
    score: scoreSectionAgainstJd(section.rawBlock, jdTokens),
  }));

  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx));

  const headerPart = parsed.headerLines.join('\n').trimEnd();
  const sectionParts = scored.map((s) => s.section.rawBlock);
  const reorderedText = [headerPart, ...sectionParts].filter(Boolean).join('\n\n');

  assertIdenticalResumeText(originalText, reorderedText);

  return {
    reorderedText,
    sectionOrder: scored.map((s) => s.section.heading),
  };
}
