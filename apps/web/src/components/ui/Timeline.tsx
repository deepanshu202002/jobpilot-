import { AlertCircle, CheckCircle2, Circle, Clock } from 'lucide-react';

export interface TimelineItem {
  id: string;
  title: string;
  description?: string;
  timestamp?: string;
  status: 'completed' | 'current' | 'pending' | 'error';
}

export function Timeline({ items, className = '' }: { items: readonly TimelineItem[]; className?: string }) {
  return (
    <ol className={`space-y-4 ${className}`}>
      {items.map((item, idx) => {
        const isLast = idx === items.length - 1;
        const Icon =
          item.status === 'completed'
            ? CheckCircle2
            : item.status === 'current'
              ? Clock
              : item.status === 'error'
                ? AlertCircle
                : Circle;
        const iconColor =
          item.status === 'completed'
            ? 'text-success'
            : item.status === 'current'
              ? 'text-accent'
              : item.status === 'error'
                ? 'text-danger'
                : 'text-neutral';

        return (
          <li key={item.id} className="relative flex gap-3 pb-1">
            {!isLast && (
              <span
                aria-hidden="true"
                className="absolute left-[9px] top-6 h-[calc(100%-8px)] w-px bg-border"
              />
            )}
            <Icon className={`mt-0.5 h-5 w-5 shrink-0 bg-surface ${iconColor}`} aria-hidden="true" />
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-medium text-fg">{item.title}</span>
                {item.timestamp && (
                  <span className="font-mono text-[11px] text-fg-muted">{item.timestamp}</span>
                )}
              </div>
              {item.description && <p className="text-xs text-fg-muted">{item.description}</p>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
