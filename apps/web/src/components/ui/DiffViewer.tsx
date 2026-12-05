import type { ParsedResume, TailoredContent } from '@jobpilot/shared';
import { Badge } from './Badge.js';

export function DiffViewer({
  original,
  tailored,
}: {
  original: ParsedResume | null;
  tailored: TailoredContent;
}) {
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <div className="rounded-sm border border-border bg-surface-muted/30 p-3">
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-muted">
          Base Resume (Original)
        </h3>
        {!original ? (
          <p className="text-xs text-fg-muted">No parsed base resume details.</p>
        ) : (
          <div className="space-y-3 text-xs">
            {original.summary && <p className="text-fg">{original.summary}</p>}
            {original.skills.length > 0 && (
              <div>
                <p className="font-semibold text-fg-muted">Skills</p>
                <p className="mt-0.5 text-fg">{original.skills.join(', ')}</p>
              </div>
            )}
            {original.experiences.map((e, i) => (
              <div key={i} className="border-t border-border pt-2">
                <p className="font-semibold text-fg">
                  {e.title} · {e.company}
                </p>
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-fg-muted">
                  {e.bullets.map((b, bi) => (
                    <li key={bi}>{b}</li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="rounded-sm border border-accent/30 bg-accent/5 p-3">
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-accent">
          Tailored Version (Fact-Cited)
        </h3>
        <div className="space-y-3 text-xs">
          <p className="font-semibold text-fg">{tailored.headline}</p>
          {tailored.summary.map((s, i) => (
            <div key={i} className="space-y-1">
              <p className="text-fg">{s.text}</p>
              <div className="flex flex-wrap gap-1">
                {s.factIds.map((id) => (
                  <Badge key={id} variant="info">
                    fact:{id.slice(0, 6)}
                  </Badge>
                ))}
              </div>
            </div>
          ))}

          {tailored.skills.length > 0 && (
            <div>
              <p className="font-semibold text-fg-muted">Tailored Skills</p>
              <div className="mt-1 space-y-1">
                {tailored.skills.map((s, i) => (
                  <div key={i} className="flex flex-wrap items-center gap-1.5">
                    <span>{s.text}</span>
                    {s.factIds.map((id) => (
                      <Badge key={id} variant="neutral">
                        {id.slice(0, 6)}
                      </Badge>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          )}

          {tailored.experience.map((e, i) => (
            <div key={i} className="border-t border-border pt-2">
              <p className="font-semibold text-fg">
                {e.title} · {e.company} ({e.dates})
              </p>
              <ul className="mt-1 list-disc space-y-1 pl-4 text-fg">
                {e.bullets.map((b, bi) => (
                  <li key={bi}>
                    <span>{b.text}</span>{' '}
                    <span className="font-mono text-[10px] text-accent">
                      [{b.factIds.map((id) => id.slice(0, 6)).join(',')}]
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
