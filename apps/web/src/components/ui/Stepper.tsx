import { Check } from 'lucide-react';

export interface StepItem {
  id: string;
  title: string;
}

export function Stepper({
  steps,
  currentIndex,
  onSelect,
}: {
  steps: readonly StepItem[];
  currentIndex: number;
  onSelect?: (index: number) => void;
}) {
  return (
    <ol className="flex flex-wrap items-center gap-2">
      {steps.map((step, idx) => {
        const done = idx < currentIndex;
        const active = idx === currentIndex;
        return (
          <li key={step.id} className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onSelect?.(idx)}
              className={`inline-flex items-center gap-2 rounded-sm border px-3 py-1.5 text-xs font-medium transition-colors ${
                active
                  ? 'border-accent bg-accent text-accent-fg'
                  : done
                    ? 'border-success/40 bg-success/10 text-success'
                    : 'border-border bg-surface text-fg-muted'
              }`}
            >
              <span className="flex h-4 w-4 items-center justify-center rounded-full border border-current text-[10px]">
                {done ? <Check className="h-3 w-3" /> : idx + 1}
              </span>
              <span>{step.title}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}
