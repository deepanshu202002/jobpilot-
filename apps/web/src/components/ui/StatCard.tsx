import { useEffect, useState, type ReactNode } from 'react';
import { useUiStore } from '../../store/ui.js';
import { Skeleton } from './States.js';

function shouldSkipMotion(reduceFlag: boolean): boolean {
  if (reduceFlag) return true;
  if (typeof window === 'undefined') return true;
  if (document.hidden) return true;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return true;
  return false;
}

export function StatCard({
  label,
  value,
  hint,
  icon,
  delta,
  loading = false,
  formatValue,
  onClick,
  className = '',
}: {
  label: string;
  value: number;
  hint?: string;
  icon?: ReactNode;
  delta?: string;
  loading?: boolean;
  formatValue?: (val: number) => string;
  onClick?: () => void;
  className?: string;
}) {
  const reduceAnimations = useUiStore((s) => s.reduceAnimations);
  const [displayValue, setDisplayValue] = useState(value);

  useEffect(() => {
    if (loading || shouldSkipMotion(reduceAnimations) || value === 0) {
      setDisplayValue(value);
      return;
    }
    const duration = 260;
    const start = performance.now();
    let raf = 0;

    const tick = (now: number) => {
      if (document.hidden) {
        setDisplayValue(value);
        return;
      }
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      setDisplayValue(Math.round(value * eased));
      if (progress < 1) {
        raf = requestAnimationFrame(tick);
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, loading, reduceAnimations]);

  const formatted = formatValue ? formatValue(displayValue) : displayValue.toLocaleString('en-US');
  const Tag = onClick ? 'button' : 'div';

  return (
    <Tag
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={`rounded-md border border-border bg-surface p-4 text-left shadow-sm transition-colors duration-fast ease-standard ${
        onClick ? 'cursor-pointer hover:border-border-strong hover:bg-surface-muted/40' : ''
      } ${className}`}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="text-xs font-medium text-fg-muted">{label}</span>
        {icon && <span className="text-fg-muted">{icon}</span>}
      </div>
      {loading ? (
        <Skeleton className="mt-2 h-8 w-20" />
      ) : (
        <div className="mt-1.5 flex items-baseline gap-2">
          <span className="text-2xl font-bold tracking-tight text-fg tabular-nums">{formatted}</span>
          {delta && <span className="text-xs font-medium text-accent">{delta}</span>}
        </div>
      )}
      {hint && <p className="mt-1 text-xs text-fg-muted">{hint}</p>}
    </Tag>
  );
}
