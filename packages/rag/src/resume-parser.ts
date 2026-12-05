import mammoth from 'mammoth';
import { extractText, getDocumentProxy } from 'unpdf';
import {
  type FactInput,
  type ParsedResume,
  ValidationError,
  parsedResumeSchema,
} from '@jobpilot/shared';
import type { LlmService } from '@jobpilot/llm';

export async function extractResumeText(buffer: Buffer, fileKind: 'pdf' | 'docx'): Promise<string> {
  let text = '';
  try {
    if (fileKind === 'pdf') {
      const pdf = await getDocumentProxy(new Uint8Array(buffer));
      const res = await extractText(pdf, { mergePages: true });
      text = res.text;
    } else {
      const res = await mammoth.extractRawText({ buffer });
      text = res.value;
    }
  } catch (err) {
    throw new ValidationError(`Unable to extract text from ${fileKind.toUpperCase()} resume`, {
      reason: err instanceof Error ? err.message : String(err),
    });
  }

  const normalized = text.replace(/\r\n/g, '\n').trim();
  const nonWsCount = normalized.replace(/\s+/g, '').length;
  if (nonWsCount < 30) {
    throw new ValidationError(
      'Resume appears to be scanned or image-only with no extractable text. Please upload a text-based PDF or DOCX.',
      { code: 'UNPARSEABLE_RESUME' },
    );
  }
  return normalized;
}

export function chunkText(text: string, maxChars = 6000): string[] {
  if (text.length <= maxChars) return [text];
  const chunks: string[] = [];
  const paragraphs = text.split(/\n{2,}/);
  let current = '';

  for (const para of paragraphs) {
    if ((current + '\n\n' + para).length > maxChars && current.length > 0) {
      chunks.push(current.trim());
      current = para;
    } else {
      current = current ? `${current}\n\n${para}` : para;
    }
  }
  if (current.trim().length > 0) {
    chunks.push(current.trim());
  }
  return chunks;
}

export function heuristicParseResume(text: string): ParsedResume {
  const emailMatch = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  const phoneMatch = text.match(/(\+?\d[\d\s\-().]{7,}\d)/);
  const urlMatches = text.match(/https?:\/\/[^\s)>\]]+/gi) ?? [];

  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const firstLine = lines[0] && lines[0].length < 80 ? lines[0] : undefined;

  const skillSection = text.match(/skills?\s*[:\n]+([^\n]+(?:\n[^\n]+){0,3})/i);
  const skills = skillSection?.[1]
    ? skillSection[1]
        .split(/[,|•·/]+/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 2 && s.length <= 40)
    : [];

  return parsedResumeSchema.parse({
    fullName: firstLine,
    email: emailMatch?.[0],
    phone: phoneMatch?.[0]?.trim(),
    skills: Array.from(new Set(skills)).slice(0, 30),
    links: Array.from(new Set(urlMatches)).slice(0, 10),
    experiences: [],
    projects: [],
    education: [],
    certifications: [],
    achievements: [],
  });
}

export async function parseResumeWithLlm(
  text: string,
  llm?: LlmService,
  options?: { localOnlyMode?: boolean },
): Promise<{ parsed: ParsedResume; usedFallback: boolean }> {
  if (!llm) {
    return { parsed: heuristicParseResume(text), usedFallback: true };
  }

  const chunks = chunkText(text, 9000);
  const combinedInput = chunks.slice(0, 2).join('\n\n--- NEXT SECTION ---\n\n');

  try {
    const res = await llm.completeJson(
      {
        localOnlyMode: options?.localOnlyMode,
        temperature: 0,
        messages: [
          {
            role: 'system',
            content:
              'Extract structured resume facts accurately. Never invent employers, dates, skills, or credentials. Return ONLY valid JSON matching the schema: {fullName?, email?, phone?, location?, summary?, skills:[], experiences:[{company,title,startDate?,endDate?,location?,bullets:[]}], projects:[{name,description?,technologies:[],bullets:[]}], education:[{institution,degree?,field?,graduationDate?}], certifications:[], achievements:[], links:[]}.',
          },
          {
            role: 'user',
            content: combinedInput,
          },
        ],
      },
      parsedResumeSchema,
    );
    return { parsed: res.data, usedFallback: false };
  } catch {
    return { parsed: heuristicParseResume(text), usedFallback: true };
  }
}

export function factsFromParsedResume(parsed: ParsedResume, resumeId: string): FactInput[] {
  const facts: FactInput[] = [];

  for (const exp of parsed.experiences) {
    const dates = [exp.startDate, exp.endDate].filter(Boolean).join(' - ');
    const header = `${exp.title} at ${exp.company}${dates ? ` (${dates})` : ''}`;
    facts.push({
      kind: 'experience',
      text: exp.bullets.length > 0 ? `${header}: ${exp.bullets.join(' ')}` : header,
      structured: exp as Record<string, unknown>,
      sourceResumeId: resumeId,
    });
  }

  for (const proj of parsed.projects) {
    const tech = proj.technologies.length > 0 ? ` [${proj.technologies.join(', ')}]` : '';
    const detail = [proj.description, ...proj.bullets].filter(Boolean).join(' ');
    facts.push({
      kind: 'project',
      text: `${proj.name}${tech}${detail ? `: ${detail}` : ''}`,
      structured: proj as Record<string, unknown>,
      sourceResumeId: resumeId,
    });
  }

  if (parsed.skills.length > 0) {
    facts.push({
      kind: 'skill',
      text: `Verified skills: ${parsed.skills.join(', ')}`,
      structured: { skills: parsed.skills },
      sourceResumeId: resumeId,
    });
  }

  for (const edu of parsed.education) {
    const detail = [edu.degree, edu.field, edu.graduationDate].filter(Boolean).join(', ');
    facts.push({
      kind: 'education',
      text: `${edu.institution}${detail ? ` — ${detail}` : ''}`,
      structured: edu as Record<string, unknown>,
      sourceResumeId: resumeId,
    });
  }

  for (const cert of parsed.certifications) {
    facts.push({
      kind: 'certification',
      text: cert,
      structured: { name: cert },
      sourceResumeId: resumeId,
    });
  }

  for (const ach of parsed.achievements) {
    facts.push({
      kind: 'achievement',
      text: ach,
      structured: { description: ach },
      sourceResumeId: resumeId,
    });
  }

  for (const link of parsed.links) {
    facts.push({
      kind: 'link',
      text: link,
      structured: { url: link },
      sourceResumeId: resumeId,
    });
  }

  return facts;
}
