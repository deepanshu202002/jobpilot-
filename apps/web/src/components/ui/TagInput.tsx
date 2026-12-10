import { useState, type KeyboardEvent } from 'react';
import { Plus, X } from 'lucide-react';
import { Button } from './Button.js';

export interface TagInputProps {
  id?: string;
  label?: string;
  hint?: string;
  values: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  suggestions?: readonly string[];
  emptyText?: string;
}

/**
 * Interactive chip/tag input for multi-value profile fields (multiple cities,
 * target roles, seniority levels, deal-breakers, blocked companies).
 */
export function TagInput({
  id,
  label,
  hint,
  values,
  onChange,
  placeholder = 'Type an item and press Enter...',
  suggestions = [],
  emptyText = 'None added yet',
}: TagInputProps) {
  const [draft, setDraft] = useState('');

  const addItem = (raw: string) => {
    const cleaned = raw.trim();
    if (!cleaned) return;
    if (values.some((v) => v.toLowerCase() === cleaned.toLowerCase())) {
      setDraft('');
      return;
    }
    onChange([...values, cleaned]);
    setDraft('');
  };

  const removeItem = (idx: number) => {
    onChange(values.filter((_, i) => i !== idx));
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addItem(draft);
    } else if (e.key === 'Backspace' && draft === '' && values.length > 0) {
      removeItem(values.length - 1);
    }
  };

  const remainingSuggestions = suggestions.filter(
    (s) => !values.some((v) => v.toLowerCase() === s.toLowerCase()),
  );

  return (
    <div className="space-y-1.5">
      {label && (
        <label htmlFor={id} className="block text-xs font-medium text-fg">
          {label}
        </label>
      )}

      <div className="flex min-h-[38px] flex-wrap items-center gap-1.5 rounded-sm border border-border bg-surface p-2">
        {values.length === 0 ? (
          <span className="px-1 text-xs text-fg-muted">{emptyText}</span>
        ) : (
          values.map((item, idx) => (
            <span
              key={`${item}-${idx}`}
              className="inline-flex items-center gap-1 rounded-sm border border-accent/30 bg-accent/10 px-2 py-0.5 text-xs font-medium text-fg"
            >
              <span>{item}</span>
              <button
                type="button"
                aria-label={`Remove ${item}`}
                onClick={() => removeItem(idx)}
                className="rounded-sm p-0.5 text-fg-muted hover:bg-surface-muted hover:text-danger"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))
        )}
      </div>

      <div className="flex gap-2">
        <input
          id={id}
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          className="h-9 flex-1 rounded-sm border border-border bg-surface px-3 text-sm text-fg placeholder:text-fg-muted"
        />
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={!draft.trim()}
          onClick={() => addItem(draft)}
        >
          <Plus className="h-3.5 w-3.5" />
          Add
        </Button>
      </div>

      {remainingSuggestions.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <span className="text-[11px] text-fg-muted">Quick add:</span>
          {remainingSuggestions.map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => addItem(item)}
              className="inline-flex items-center gap-1 rounded-sm border border-border bg-surface-muted/60 px-2 py-0.5 text-[11px] text-fg-muted transition-colors hover:border-accent/40 hover:text-fg"
            >
              <Plus className="h-2.5 w-2.5" />
              {item}
            </button>
          ))}
        </div>
      )}

      {hint && <p className="text-xs text-fg-muted">{hint}</p>}
    </div>
  );
}
