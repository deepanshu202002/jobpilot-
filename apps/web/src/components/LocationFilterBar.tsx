const QUICK_LOCATIONS = [
  { label: 'India (All Cities)', value: 'India' },
  { label: 'Bengaluru', value: 'Bengaluru' },
  { label: 'Hyderabad', value: 'Hyderabad' },
  { label: 'Chennai', value: 'Chennai' },
  { label: 'Pune', value: 'Pune' },
  { label: 'Mumbai', value: 'Mumbai' },
  { label: 'Delhi NCR', value: 'Delhi NCR' },
] as const;

interface LocationFilterBarProps {
  value: string;
  preferredCities: readonly string[];
  hidePreferredButton?: boolean;
  onChange: (nextValue: string) => void;
}

export function parseLocationTokens(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function arePreferredCitiesActive(raw: string, preferredCities: readonly string[]): boolean {
  if (preferredCities.length === 0) return false;
  const activeLower = new Set(parseLocationTokens(raw).map((t) => t.toLowerCase()));
  return preferredCities.every((c) => activeLower.has(c.trim().toLowerCase()));
}

export function togglePreferredCitiesFilter(
  raw: string,
  preferredCities: readonly string[],
): string {
  const activeTokens = parseLocationTokens(raw);
  const activeLower = new Set(activeTokens.map((t) => t.toLowerCase()));
  if (arePreferredCitiesActive(raw, preferredCities)) {
    const prefSet = new Set(preferredCities.map((c) => c.trim().toLowerCase()));
    return activeTokens.filter((t) => !prefSet.has(t.toLowerCase())).join(', ');
  }
  const merged = [...activeTokens];
  for (const c of preferredCities) {
    const trimmed = c.trim();
    if (trimmed && !activeLower.has(trimmed.toLowerCase())) {
      merged.push(trimmed);
    }
  }
  return merged.join(', ');
}

export function LocationFilterBar({
  value,
  preferredCities,
  hidePreferredButton = false,
  onChange,
}: LocationFilterBarProps) {
  const activeTokens = parseLocationTokens(value);
  const activeLower = new Set(activeTokens.map((t) => t.toLowerCase()));

  const toggleToken = (token: string) => {
    const norm = token.toLowerCase();
    const next = activeLower.has(norm)
      ? activeTokens.filter((t) => t.toLowerCase() !== norm)
      : [...activeTokens, token];
    onChange(next.join(', '));
  };

  const allPreferredActive = arePreferredCitiesActive(value, preferredCities);

  return (
    <div className="mb-3 flex flex-wrap items-center gap-1.5">
      <span className="text-[11px] font-medium text-fg-muted">Locations:</span>
      {!hidePreferredButton && preferredCities.length > 0 && (
        <button
          type="button"
          onClick={() => onChange(togglePreferredCitiesFilter(value, preferredCities))}
          className={`rounded-sm border px-2 py-0.5 text-[11px] transition-colors ${
            allPreferredActive
              ? 'border-accent bg-accent/15 font-medium text-fg'
              : 'border-border bg-surface text-fg-muted hover:text-fg'
          }`}
        >
          {allPreferredActive ? '✓ ' : ''}Preferred Cities ({preferredCities.join(', ')})
        </button>
      )}
      {QUICK_LOCATIONS.map((loc) => {
        const active = activeLower.has(loc.value.toLowerCase());
        return (
          <button
            key={loc.value}
            type="button"
            onClick={() => toggleToken(loc.value)}
            className={`rounded-sm border px-2 py-0.5 text-[11px] transition-colors ${
              active
                ? 'border-accent bg-accent/15 font-medium text-fg'
                : 'border-border bg-surface text-fg-muted hover:text-fg'
            }`}
          >
            {active ? '✓ ' : '+ '}
            {loc.label}
          </button>
        );
      })}
    </div>
  );
}
