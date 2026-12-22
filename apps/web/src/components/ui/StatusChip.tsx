import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  HelpCircle,
  MinusCircle,
} from 'lucide-react';

export type StatusKind =
  | 'connected'
  | 'pending'
  | 'expired'
  | 'needs_attention'
  | 'applied'
  | 'approved'
  | 'skipped'
  | 'error'
  | 'unverified'
  | 'neutral';

const STATUS_META: Record<
  StatusKind,
  { label: string; className: string; icon: typeof CheckCircle2 }
> = {
  connected: {
    label: 'Connected',
    className: 'bg-success/12 text-success border-success/30',
    icon: CheckCircle2,
  },
  applied: {
    label: 'Applied',
    className: 'bg-success/12 text-success border-success/30',
    icon: CheckCircle2,
  },
  approved: {
    label: 'Approved',
    className: 'bg-success/12 text-success border-success/30',
    icon: CheckCircle2,
  },
  pending: {
    label: 'Pending',
    className: 'bg-info/12 text-info border-info/30',
    icon: Clock,
  },
  needs_attention: {
    label: 'Needs attention',
    className: 'bg-warning/12 text-warning border-warning/30',
    icon: AlertTriangle,
  },
  unverified: {
    label: 'Unverified seniority',
    className: 'bg-warning/12 text-warning border-warning/30',
    icon: HelpCircle,
  },
  expired: {
    label: 'Expired',
    className: 'bg-neutral/15 text-fg-muted border-border',
    icon: Clock,
  },
  skipped: {
    label: 'Skipped',
    className: 'bg-neutral/15 text-fg-muted border-border',
    icon: MinusCircle,
  },
  neutral: {
    label: 'Inactive',
    className: 'bg-neutral/15 text-fg-muted border-border',
    icon: MinusCircle,
  },
  error: {
    label: 'Error',
    className: 'bg-danger/12 text-danger border-danger/30',
    icon: AlertCircle,
  },
};

export function StatusChip({
  status,
  label,
  className = '',
}: {
  status: StatusKind;
  label?: string;
  className?: string;
}) {
  const meta = STATUS_META[status];
  const Icon = meta.icon;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-pill border px-2.5 py-0.5 text-xs font-medium ${meta.className} ${className}`}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{label ?? meta.label}</span>
    </span>
  );
}
