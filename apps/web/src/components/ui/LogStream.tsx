import type { LogLine } from '../../store/ui.js';
import { EmptyState } from './States.js';

const LEVEL_STYLES: Record<LogLine['level'], string> = {
  info: 'text-info',
  warn: 'text-warning',
  error: 'text-danger',
};

export function LogStream({ logs }: { logs: LogLine[] }) {
  if (logs.length === 0) {
    return (
      <EmptyState
        title="No live events yet"
        description="Trigger a manual run or wait for the hourly scheduler to see live pipeline logs."
      />
    );
  }

  return (
    <div className="max-h-72 overflow-y-auto rounded-sm border border-border bg-bg p-3 font-mono text-xs leading-relaxed">
      {logs.map((line) => (
        <div key={line.id} className="flex gap-2 py-0.5">
          <span className="shrink-0 text-fg-muted">{line.ts.slice(11, 19)}</span>
          <span className={`w-12 shrink-0 uppercase ${LEVEL_STYLES[line.level]}`}>
            {line.level}
          </span>
          <span className="shrink-0 text-accent">[{line.stage}]</span>
          <span className="break-words text-fg">{line.message}</span>
        </div>
      ))}
    </div>
  );
}
