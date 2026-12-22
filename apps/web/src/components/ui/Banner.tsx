import { AlertCircle, AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import type { ReactNode } from 'react';

export type BannerVariant = 'info' | 'success' | 'warning' | 'danger';

const STYLES: Record<BannerVariant, { box: string; icon: typeof Info }> = {
  info: { box: 'border-info/30 bg-info/10 text-info', icon: Info },
  success: { box: 'border-success/30 bg-success/10 text-success', icon: CheckCircle2 },
  warning: { box: 'border-warning/30 bg-warning/10 text-warning', icon: AlertTriangle },
  danger: { box: 'border-danger/30 bg-danger/10 text-danger', icon: AlertCircle },
};

export function Banner({
  variant = 'info',
  title,
  children,
  actions,
  className = '',
}: {
  variant?: BannerVariant;
  title?: string;
  children: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  const { box, icon: Icon } = STYLES[variant];
  return (
    <div
      role={variant === 'danger' ? 'alert' : 'status'}
      className={`flex flex-wrap items-start justify-between gap-3 rounded-md border px-3.5 py-2.5 text-xs ${box} ${className}`}
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <div className="min-w-0 space-y-0.5 text-fg">
          {title && <div className="font-semibold">{title}</div>}
          <div className="text-fg-muted">{children}</div>
        </div>
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}
