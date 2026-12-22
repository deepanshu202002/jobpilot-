import { Check, X } from 'lucide-react';
import { useState } from 'react';
import type { ParsedResume, TailoredContent } from '@jobpilot/shared';
import { Badge } from './Badge.js';

function ChangeReviewToggle({
  itemKey,
  decisions,
  onToggle,
}: {
  itemKey: string;
  decisions: Record<string, 'accepted' | 'rejected'>;
  onToggle: (key: string, decision: 'accepted' | 'rejected') => void;
}) {
  const state = decisions[itemKey];
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5">
      <button
        type="button"
        aria-label={`Accept change ${itemKey}`}
        onClick={() => onToggle(itemKey, 'accepted')}
        className={`rounded p-0.5 transition-colors ${
          state === 'accepted'
            ? 'bg-success/20 text-success'
            : 'text-fg-muted hover:bg-surface-muted hover:text-success'
        }`}
      >
        <Check className="h-3 w-3" />
      </button>
      <button
        type="button"
        aria-label={`Reject change ${itemKey}`}
        onClick={() => onToggle(itemKey, 'rejected')}
        className={`rounded p-0.5 transition-colors ${
          state === 'rejected'
            ? 'bg-danger/20 text-danger'
            : 'text-fg-muted hover:bg-surface-muted hover:text-danger'
        }`}
      >
        <X className="h-3 w-3" />
      </button>
    </span>
  );
}

export function DiffViewer({
  original,
  tailored,
}: {
  original: ParsedResume | null;
  tailored: TailoredContent;
}) {
  const [decisions, setDecisions] = useState<Record<string, 'accepted' | 'rejected'>>({});

  const toggle = (key: string, decision: 'accepted' | 'rejected') => {
    setDecisions((prev) => {
      if (prev[key] === decision) {
        const next = { ...prev };
        delete next[key];
        return next;
      }
      return { ...prev, [key]: decision };
    });
  };

  const acceptedCount = Object.values(decisions).filter((d) => d === 'accepted').length;
  const rejectedCount = Object.values(decisions).filter((d) => d === 'rejected').length;

  return (
    <div className="space-y-3">
      {(acceptedCount > 0 || rejectedCount > 0) && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
          <span>Inline change review:</span>
          {acceptedCount > 0 && <Badge variant="success">{acceptedCount} accepted</Badge>}
          {rejectedCount > 0 && <Badge variant="danger">{rejectedCount} flagged</Badge>}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-md border border-border bg-surface-muted/30 p-3.5">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-muted">
            Base Resume (Original)
          </h3>
          {!original ? (
            <p className="text-xs text-fg-muted">No parsed base resume details.</p>
          ) : (
            <div className="space-y-3 text-xs">
              {original.summary && <p className="leading-relaxed text-fg">{original.summary}</p>}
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

        <div className="rounded-md border border-accent/30 bg-accent/5 p-3.5">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-accent">
            Tailored Version (Fact-Cited)
          </h3>
          <div className="space-y-3 text-xs">
            <p className="font-semibold text-fg">{tailored.headline}</p>
            {tailored.summary.map((s, i) => {
              const key = `summary-${i}`;
              const status = decisions[key];
              return (
                <div
                  key={key}
                  className={`rounded-sm border p-2 transition-colors ${
                    status === 'accepted'
                      ? 'border-success/40 bg-success/8'
                      : status === 'rejected'
                        ? 'border-danger/40 bg-danger/8 opacity-75'
                        : 'border-border/60 bg-surface/60'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="leading-relaxed text-fg">{s.text}</p>
                    <ChangeReviewToggle itemKey={key} decisions={decisions} onToggle={toggle} />
                  </div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {s.factIds.map((id) => (
                      <Badge key={id} variant="info">
                        fact:{id.slice(0, 6)}
                      </Badge>
                    ))}
                  </div>
                </div>
              );
            })}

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
                <ul className="mt-1 space-y-1.5">
                  {e.bullets.map((b, bi) => {
                    const key = `exp-${i}-${bi}`;
                    const status = decisions[key];
                    return (
                      <li
                        key={key}
                        className={`flex items-start justify-between gap-2 rounded-sm px-2 py-1 ${
                          status === 'accepted'
                            ? 'bg-success/10'
                            : status === 'rejected'
                              ? 'bg-danger/10 line-through opacity-75'
                              : ''
                        }`}
                      >
                        <div className="text-fg">
                          <span>{b.text}</span>{' '}
                          <span className="font-mono text-[10px] text-accent">
                            [{b.factIds.map((id) => id.slice(0, 6)).join(',')}]
                          </span>
                        </div>
                        <ChangeReviewToggle itemKey={key} decisions={decisions} onToggle={toggle} />
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
