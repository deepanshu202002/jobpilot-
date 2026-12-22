import { useEffect, useRef, type InputHTMLAttributes } from 'react';

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label?: string;
  indeterminate?: boolean;
}

export function Checkbox({
  label,
  indeterminate = false,
  className = '',
  id,
  ...rest
}: CheckboxProps) {
  const ref = useRef<HTMLInputElement>(null);
  const inputId = id ?? rest.name;

  useEffect(() => {
    if (ref.current) {
      ref.current.indeterminate = indeterminate;
    }
  }, [indeterminate]);

  return (
    <label
      htmlFor={inputId}
      className={`inline-flex cursor-pointer items-center gap-2 text-sm text-fg ${
        rest.disabled ? 'cursor-not-allowed opacity-50' : ''
      } ${className}`}
    >
      <input
        ref={ref}
        id={inputId}
        type="checkbox"
        className="h-4 w-4 rounded border-border-strong bg-surface text-accent accent-[rgb(var(--color-accent))]"
        {...rest}
      />
      {label && <span>{label}</span>}
    </label>
  );
}
