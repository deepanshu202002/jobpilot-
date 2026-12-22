import { Check, Copy, Pause, Play, Search, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { LogLine } from '../../store/ui.js';
import { Button } from './Button.js';
import { EmptyState } from './States.js';

const LEVEL_STYLES: Record<LogLine['level'], string> = {
  info: 'text-info bg-info/10 border-info/25',
  warn: 'text-warning bg-warning/10 border-warning/25',
  error: 'text-danger bg-danger/10 border-danger/25',
};

function getPlainEnglishHint(message: string): string | null {
  const lower = message.toLowerCase();
  if (/429|quota|rate[- ]?limit|resource_exhausted/.test(lower)) {
    return 'Hint: Provider rate limit hit — JobPilot will retry or fall back to another configured model.';
  }
  if (/503|unavailable|high demand|overloaded/.test(lower)) {
    return 'Hint: Upstream LLM is temporarily busy; wait briefly or enable a fallback model in Settings.';
  }
  if (/captcha|verify it'?s you|security check|not secure/.test(lower)) {
    return 'Hint: Website requested human verification — open Settings -> Connections to sign in manually.';
  }
  if (/login|unauthorized|401|session expired|not logged in/.test(lower)) {
    return 'Hint: Portal session may have expired — reconnect the account in Settings -> Connections.';
  }
  if (/timeout|timed out|etimedout/.test(lower)) {
    return 'Hint: Network or portal took too long to respond; try rerunning that single source.';
  }
  return null;
}

function formatReadableTime(ts: string): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts.slice(11, 19);
  return d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function LogStream({
  logs,
  onClear,
}: {
  logs: LogLine[];
  onClear?: () => void;
}) {
  const [levelFilter, setLevelFilter] = useState<'all' | LogLine['level']>('all');
  const [stageFilter, setStageFilter] = useState<string>('all');
  const [query, setQuery] = useState('');
  const [paused, setPaused] = useState(false);
  const [pausedSnapshot, setPausedSnapshot] = useState<LogLine[] | null>(null);
  const [copied, setCopied] = useState(false);

  const sourceLogs = paused && pausedSnapshot ? pausedSnapshot : logs;

  const stages = useMemo(() => {
    const set = new Set<string>();
    for (const l of logs) {
      if (l.stage) set.add(l.stage);
    }
    return Array.from(set).sort();
  }, [logs]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sourceLogs.filter((l) => {
      if (levelFilter !== 'all' && l.level !== levelFilter) return false;
      if (stageFilter !== 'all' && l.stage !== stageFilter) return false;
      if (q && !`${l.stage} ${l.message}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [sourceLogs, levelFilter, stageFilter, query]);

  const togglePause = () => {
    if (paused) {
      setPaused(false);
      setPausedSnapshot(null);
    } else {
      setPausedSnapshot(logs);
      setPaused(true);
    }
  };

  const handleCopy = async () => {
    const text = filtered
      .map((l) => `${l.ts} [${l.level.toUpperCase()}] [${l.stage}] ${l.message}`)
      .join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable in restricted browser context
    }
  };

  if (logs.length === 0) {
    return (
      <EmptyState
        title="No live events yet"
        description="Trigger a manual run or wait for the scheduled run to stream live pipeline logs here."
      />
    );
  }

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {(['all', 'info', 'warn', 'error'] as const).map((lvl) => (
            <button
              key={lvl}
              type="button"
              onClick={() => setLevelFilter(lvl)}
              className={`rounded-pill border px-2.5 py-0.5 text-[11px] font-medium capitalize transition-colors ${
                levelFilter === lvl
                  ? 'border-accent bg-accent/12 text-accent'
                  : 'border-border bg-surface text-fg-muted hover:text-fg'
              }`}
            >
              {lvl}
            </button>
          ))}
          <select
            aria-label="Filter logs by stage"
            value={stageFilter}
            onChange={(e) => setStageFilter(e.target.value)}
            className="h-7 rounded-sm border border-border bg-surface px-2 text-[11px] text-fg"
          >
            <option value="all">All stages</option>
            {stages.map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1.5 h-3.5 w-3.5 text-fg-muted" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter text..."
              aria-label="Filter log text"
              className="h-7 w-36 rounded-sm border border-border bg-surface pl-7 pr-2 text-[11px] text-fg placeholder:text-fg-muted focus:border-border-strong focus:outline-none sm:w-44"
            />
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <Button variant="secondary" size="sm" onClick={togglePause}>
            {paused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
            <span>{paused ? 'Resume' : 'Pause'}</span>
          </Button>
          <Button variant="secondary" size="sm" onClick={() => void handleCopy()}>
            {copied ? <Check className="h-3 w-3 text-success" /> : <Copy className="h-3 w-3" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </Button>
          {onClear && (
            <Button variant="ghost" size="sm" onClick={onClear} aria-label="Clear logs">
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>
      </div>

      {paused && (
        <div className="text-[11px] text-warning">
          Log view paused ({logs.length - (pausedSnapshot?.length ?? logs.length)} newer event(s) buffered).
        </div>
      )}

      <div className="max-h-80 overflow-y-auto rounded-md border border-border bg-bg p-3 font-mono text-xs leading-relaxed">
        {filtered.length === 0 ? (
          <div className="py-6 text-center font-sans text-xs text-fg-muted">
            No log lines match the current filter.
          </div>
        ) : (
          filtered.map((line) => {
            const hint = line.level === 'error' || line.level === 'warn' ? getPlainEnglishHint(line.message) : null;
            return (
              <div
                key={line.id}
                className={`space-y-0.5 rounded px-1.5 py-1 ${
                  line.level === 'error' ? 'bg-danger/8' : line.level === 'warn' ? 'bg-warning/5' : ''
                }`}
              >
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="shrink-0 tabular-nums text-fg-muted">
                    {formatReadableTime(line.ts)}
                  </span>
                  <span
                    className={`shrink-0 rounded border px-1.5 py-px text-[10px] font-semibold uppercase ${LEVEL_STYLES[line.level]}`}
                  >
                    {line.level}
                  </span>
                  <span className="shrink-0 text-accent">[{line.stage}]</span>
                  <span className="min-w-0 flex-1 break-words text-fg">{line.message}</span>
                </div>
                {hint && <div className="pl-[72px] font-sans text-[11px] text-fg-muted">{hint}</div>}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
