import type { Job, Profile, TailoredContent } from '@jobpilot/shared';

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const BASE_CSS = `
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    color: #0f172a;
    line-height: 1.45;
    font-size: 10.5pt;
    margin: 0;
    padding: 0;
  }
  .page { max-width: 780px; margin: 0 auto; padding: 28px 34px; }
  h1 { font-size: 20pt; margin: 0 0 4px 0; letter-spacing: -0.02em; }
  .contact { font-size: 9pt; color: #475569; margin-bottom: 14px; }
  .headline { font-size: 11pt; font-weight: 600; color: #1e293b; margin-bottom: 12px; }
  h2 {
    font-size: 10.5pt;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    border-bottom: 1px solid #cbd5e1;
    padding-bottom: 3px;
    margin: 14px 0 8px 0;
    color: #1e293b;
  }
  .role-header { display: flex; justify-content: space-between; font-weight: 600; margin-top: 8px; }
  .dates { font-weight: 400; color: #475569; font-size: 9.5pt; }
  ul { margin: 4px 0 8px 18px; padding: 0; }
  li { margin-bottom: 3px; }
  p { margin: 0 0 10px 0; }
`;

export function renderResumeHtml(content: TailoredContent, profile: Profile | null): string {
  const name = escapeHtml(profile?.fullName || 'Candidate');
  const contactParts = [
    profile?.email,
    profile?.phone,
    profile?.location,
    profile?.links.github,
    profile?.links.linkedin,
  ]
    .filter((v): v is string => Boolean(v && v.trim()))
    .map(escapeHtml);

  const summaryHtml = content.summary.map((s) => `<p>${escapeHtml(s.text)}</p>`).join('');
  const skillsHtml = content.skills.map((s) => escapeHtml(s.text)).join(' · ');

  const expHtml = content.experience
    .map(
      (exp) => `
      <div>
        <div class="role-header">
          <span>${escapeHtml(exp.title)} — ${escapeHtml(exp.company)}</span>
          <span class="dates">${escapeHtml(exp.dates)}</span>
        </div>
        <ul>
          ${exp.bullets.map((b) => `<li>${escapeHtml(b.text)}</li>`).join('')}
        </ul>
      </div>`,
    )
    .join('');

  const projHtml =
    content.projects.length > 0
      ? `<h2>Projects</h2>` +
        content.projects
          .map(
            (proj) => `
          <div>
            <div class="role-header"><span>${escapeHtml(proj.name)}</span></div>
            <ul>${proj.bullets.map((b) => `<li>${escapeHtml(b.text)}</li>`).join('')}</ul>
          </div>`,
          )
          .join('')
      : '';

  const eduHtml =
    content.education.length > 0
      ? `<h2>Education</h2><ul>${content.education
          .map((e) => `<li>${escapeHtml(e.text)}</li>`)
          .join('')}</ul>`
      : '';

  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${name} — Resume</title><style>${BASE_CSS}</style></head>
<body>
  <div class="page">
    <h1>${name}</h1>
    <div class="contact">${contactParts.join(' | ')}</div>
    <div class="headline">${escapeHtml(content.headline)}</div>
    ${summaryHtml ? `<h2>Summary</h2>${summaryHtml}` : ''}
    ${skillsHtml ? `<h2>Skills</h2><p>${skillsHtml}</p>` : ''}
    ${expHtml ? `<h2>Experience</h2>${expHtml}` : ''}
    ${projHtml}
    ${eduHtml}
  </div>
</body>
</html>`;
}

export function renderCoverLetterHtml(
  content: TailoredContent,
  profile: Profile | null,
  job: Pick<Job, 'company' | 'title'>,
): string {
  const name = escapeHtml(profile?.fullName || 'Candidate');
  const contactParts = [profile?.email, profile?.phone, profile?.location]
    .filter((v): v is string => Boolean(v && v.trim()))
    .map(escapeHtml);

  const body = content.coverLetterParagraphs.map((p) => `<p>${escapeHtml(p.text)}</p>`).join('\n');

  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${name} — Cover Letter</title><style>${BASE_CSS}</style></head>
<body>
  <div class="page">
    <h1>${name}</h1>
    <div class="contact">${contactParts.join(' | ')}</div>
    <p><strong>Re: ${escapeHtml(job.title)} at ${escapeHtml(job.company)}</strong></p>
    <p>Dear Hiring Team,</p>
    ${body}
    <p>Sincerely,<br/>${name}</p>
  </div>
</body>
</html>`;
}

export function renderCoverLetterPlainText(
  paragraphs: ReadonlyArray<{ text: string }>,
  profile: Profile | null,
  job: Pick<Job, 'company' | 'title'>,
): string {
  const name = profile?.fullName || 'Candidate';
  return [
    `Re: ${job.title} at ${job.company}`,
    '',
    'Dear Hiring Team,',
    '',
    ...paragraphs.flatMap((p) => [p.text.trim(), '']),
    'Sincerely,',
    name,
  ].join('\n');
}

export function renderTailoredDocumentHtml(
  kind: 'resume' | 'cover_letter',
  content: TailoredContent,
  profile: Profile | null,
  job: Pick<Job, 'company' | 'title'>,
): string {
  return kind === 'cover_letter'
    ? renderCoverLetterHtml(content, profile, job)
    : renderResumeHtml(content, profile);
}
