export interface FunnelStage {
  label: string;
  count: number;
  colorClass?: string;
}

export function FunnelChart({
  stages,
  title = 'Pipeline funnel',
  className = '',
}: {
  stages: readonly FunnelStage[];
  title?: string;
  className?: string;
}) {
  const max = Math.max(1, ...stages.map((s) => s.count));

  return (
    <div className={`space-y-2.5 ${className}`} role="region" aria-label={title}>
      <div className="space-y-2">
        {stages.map((stage, idx) => {
          const pct = Math.round((stage.count / max) * 100);
          const convPct =
            idx > 0 && stages[idx - 1]!.count > 0
              ? Math.round((stage.count / stages[idx - 1]!.count) * 100)
              : null;
          return (
            <div key={stage.label} className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-fg">{stage.label}</span>
                <span className="tabular-nums text-fg-muted">
                  <strong className="font-semibold text-fg">
                    {stage.count.toLocaleString('en-US')}
                  </strong>
                  {convPct !== null ? ` (${convPct}%)` : ''}
                </span>
              </div>
              <div className="h-2.5 w-full overflow-hidden rounded-pill bg-surface-muted">
                <div
                  className={`h-full rounded-pill transition-[width] duration-slow ease-standard ${
                    stage.colorClass ?? 'bg-accent'
                  }`}
                  style={{ width: `${stage.count === 0 ? 0 : Math.max(3, pct)}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>

      {/* Screen-reader tabular fallback */}
      <table className="sr-only">
        <caption>{title}</caption>
        <thead>
          <tr>
            <th>Stage</th>
            <th>Count</th>
          </tr>
        </thead>
        <tbody>
          {stages.map((s) => (
            <tr key={s.label}>
              <td>{s.label}</td>
              <td>{s.count}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
