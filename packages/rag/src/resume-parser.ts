import mammoth from 'mammoth';
import { extractText, getDocumentProxy } from 'unpdf';
import {
  type FactInput,
  type ParsedResume,
  ValidationError,
  parsedResumeSchema,
} from '@jobpilot/shared';
import type { LlmService } from '@jobpilot/llm';

export async function inspectPdfBuffer(
  buffer: Buffer | Uint8Array,
): Promise<{ pageCount: number; text: string }> {
  const bytes = buffer instanceof Uint8Array ? new Uint8Array(buffer) : new Uint8Array(buffer);
  const pdf = await getDocumentProxy(bytes);
  const res = await extractText(pdf, { mergePages: true });
  return {
    pageCount: pdf.numPages,
    text: String(res.text ?? '').trim(),
  };
}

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
  const fullUrls = text.match(/https?:\/\/[^\s)>\]]+/gi) ?? [];
  const bareLinks =
    text.match(/\b(?:github\.com|linkedin\.com\/in|kaggle\.com|huggingface\.co)\/[^\s,)>]+/gi) ??
    [];
  const links = Array.from(new Set([...fullUrls, ...bareLinks.map((l) => `https://${l}`)])).slice(
    0,
    12,
  );

  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const firstLine = lines[0] && lines[0].length < 80 ? lines[0] : undefined;

  const skillSection = text.match(
    /(?:technical\s+)?skills?|technologies|core\s+competencies|tools\s*(?:&|and)?\s*frameworks?/i,
  );
  let skills: string[] = [];
  if (skillSection && skillSection.index !== undefined) {
    const slice = text.slice(skillSection.index, skillSection.index + 900);
    const skillLines = slice.split('\n').slice(0, 8).join(', ');
    skills = skillLines
      .replace(/^(?:technical\s+)?skills?[:\s]*/i, '')
      .split(/[,|•·/]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2 && s.length <= 45 && !/^\d+$/.test(s));
  }

  // Extract section-based lines for experience, projects, education, certifications
  const experiences: ParsedResume['experiences'] = [];
  const projects: ParsedResume['projects'] = [];
  const education: ParsedResume['education'] = [];
  const certifications: string[] = [];
  const achievements: string[] = [];

  type Section =
    'none' | 'experience' | 'projects' | 'education' | 'certifications' | 'achievements';
  let current: Section = 'none';
  const expBullets: string[] = [];
  const projBullets: string[] = [];

  for (const line of lines) {
    if (line.length < 45 && /^(?:work\s+)?experience|employment/i.test(line)) {
      current = 'experience';
      continue;
    }
    if (line.length < 45 && /^projects?/i.test(line)) {
      current = 'projects';
      continue;
    }
    if (line.length < 45 && /^education|academic/i.test(line)) {
      current = 'education';
      continue;
    }
    if (line.length < 45 && /^certifications?|licenses?/i.test(line)) {
      current = 'certifications';
      continue;
    }
    if (line.length < 45 && /^achievements?|awards?|honors?/i.test(line)) {
      current = 'achievements';
      continue;
    }
    if (line.length < 45 && /^(?:technical\s+)?skills?|summary|profile/i.test(line)) {
      current = 'none';
      continue;
    }

    if (current === 'experience' && line.length > 15 && expBullets.length < 15) {
      expBullets.push(line.replace(/^[•\-*]\s*/, ''));
    } else if (current === 'projects' && line.length > 15 && projBullets.length < 12) {
      projBullets.push(line.replace(/^[•\-*]\s*/, ''));
    } else if (current === 'education' && line.length > 8 && education.length < 4) {
      education.push({ institution: line });
    } else if (current === 'certifications' && line.length > 5 && certifications.length < 8) {
      certifications.push(line.replace(/^[•\-*]\s*/, ''));
    } else if (current === 'achievements' && line.length > 8 && achievements.length < 8) {
      achievements.push(line.replace(/^[•\-*]\s*/, ''));
    }
  }

  if (expBullets.length > 0) {
    experiences.push({
      company: 'Extracted Experience',
      title: 'Role History',
      bullets: expBullets,
    });
  }
  if (projBullets.length > 0) {
    projects.push({
      name: 'Extracted Projects',
      technologies: [],
      bullets: projBullets,
    });
  }

  return parsedResumeSchema.parse({
    fullName: firstLine,
    email: emailMatch?.[0],
    phone: phoneMatch?.[0]?.trim(),
    skills: Array.from(new Set(skills)).slice(0, 35),
    links,
    experiences,
    projects,
    education,
    certifications,
    achievements,
  });
}

export async function parseResumeWithLlm(
  text: string,
  llm?: LlmService,
  options?: { localOnlyMode?: boolean },
): Promise<{ parsed: ParsedResume; usedFallback: boolean; errorReason?: string }> {
  if (!llm) {
    return { parsed: heuristicParseResume(text), usedFallback: true };
  }

  const compact = text
    .replace(/[ \t]+/g, ' ')
    .trim()
    .slice(0, 12_000);

  try {
    const res = await llm.completeJson(
      {
        localOnlyMode: options?.localOnlyMode,
        temperature: 0,
        maxTokens: 1400,
        messages: [
          {
            role: 'system',
            content:
              'Extract resume JSON accurately without inventing anything. Keep bullets concise. Return ONLY JSON: {fullName?, email?, phone?, location?, skills:[], experiences:[{company,title,startDate?,endDate?,bullets:[]}], projects:[{name,technologies:[],bullets:[]}], education:[{institution,degree?,field?,graduationDate?}], certifications:[], achievements:[], links:[]}.',
          },
          {
            role: 'user',
            content: compact,
          },
        ],
      },
      parsedResumeSchema,
      1,
    );
    return { parsed: res.data, usedFallback: false };
  } catch (err) {
    return {
      parsed: heuristicParseResume(text),
      usedFallback: true,
      errorReason: err instanceof Error ? err.message : String(err),
    };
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
