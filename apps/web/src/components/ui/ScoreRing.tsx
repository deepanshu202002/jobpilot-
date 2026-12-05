export function ScoreRing({
  score,
  size = 44,
}: {
  score: number | null | undefined;
  size?: number;
}) {
  const val =
    score === null || score === undefined ? 0 : Math.max(0, Math.min(100, Math.round(score)));
  const r = 16;
  const circ = 2 * Math.PI * r;
  const offset = circ - (val / 100) * circ;

  const strokeClass =
    score === null || score === undefined
      ? 'stroke-border'
      : val >= 75
        ? 'stroke-success'
        : val >= 50
          ? 'stroke-warning'
          : 'stroke-danger';

  return (
    <div
      className="relative inline-flex shrink-0 items-center justify-center"
      style={{ width: size, height: size }}
      aria-label={score === null || score === undefined ? 'Unscored' : `Match score ${val}`}
    >
      <svg viewBox="0 0 40 40" className="h-full w-full -rotate-90">
        <circle
          cx="20"
          cy="20"
          r={r}
          fill="none"
          strokeWidth="3.5"
          className="stroke-surface-muted"
        />
        <circle
          cx="20"
          cy="20"
          r={r}
          fill="none"
          strokeWidth="3.5"
          strokeDasharray={circ}
          strokeDashoffset={offset}
          strokeLinecap="round"
          className={strokeClass}
        />
      </svg>
      <span className="absolute font-mono text-xs font-semibold text-fg">
        {score === null || score === undefined ? '—' : val}
      </span>
    </div>
  );
}
