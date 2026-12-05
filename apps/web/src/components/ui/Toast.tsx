import { X } from 'lucide-react';
import { useUiStore } from '../../store/ui.js';

const VARIANT_CLASSES = {
  info: 'border-info/40 bg-surface text-fg',
  success: 'border-success/40 bg-surface text-fg',
  warning: 'border-warning/40 bg-surface text-fg',
  danger: 'border-danger/40 bg-surface text-fg',
};

export function ToastViewport() {
  const toasts = useUiStore((s) => s.toasts);
  const dismissToast = useUiStore((s) => s.dismissToast);

  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed bottom-4 right-4 z-50 flex w-80 max-w-[90vw] flex-col gap-2"
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`flex items-start justify-between gap-2 rounded-md border p-3 shadow-lg ${VARIANT_CLASSES[t.variant]}`}
        >
          <div className="text-xs">
            <p className="font-semibold">{t.title}</p>
            {t.description && <p className="mt-0.5 text-fg-muted">{t.description}</p>}
          </div>
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => dismissToast(t.id)}
            className="rounded p-0.5 text-fg-muted hover:text-fg"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
