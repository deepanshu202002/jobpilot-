import type { DateFilterPreset, TimelineFilterValue } from '../lib/date-filter.js';

interface TimelineControlProps {
  label: string;
  selectAriaLabel: string;
  fromAriaLabel: string;
  toAriaLabel: string;
  includeExtendedRanges?: boolean;
  value: TimelineFilterValue;
  onChange: (next: TimelineFilterValue) => void;
}

export function DateTimelineFilter({
  label,
  selectAriaLabel,
  fromAriaLabel,
  toAriaLabel,
  includeExtendedRanges = false,
  value,
  onChange,
}: TimelineControlProps) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs font-medium text-fg-muted">{label}:</span>
      <select
        aria-label={selectAriaLabel}
        value={value.preset}
        onChange={(e) => {
          const preset = e.target.value as DateFilterPreset;
          onChange({
            preset,
            fromDate: preset === 'range' ? value.fromDate : '',
            toDate: preset === 'range' ? value.toDate : '',
          });
        }}
        className="h-8 rounded-sm border border-border bg-surface px-2 text-xs text-fg"
      >
        <option value="">All Dates</option>
        <option value="today">Today</option>
        <option value="yesterday">Yesterday</option>
        <option value="1">Last 24 hours</option>
        <option value="3">Last 3 days</option>
        <option value="7">Last 7 days</option>
        {includeExtendedRanges && <option value="14">Last 14 days</option>}
        <option value="30">Last 30 days</option>
        {includeExtendedRanges && <option value="90">Last 3 months</option>}
        <option value="range">Custom Timeline</option>
      </select>
      <input
        type="date"
        aria-label={fromAriaLabel}
        title="From date"
        value={value.fromDate}
        onChange={(e) => {
          const fromDate = e.target.value;
          const nextHasRange = Boolean(fromDate || value.toDate);
          onChange({
            preset: nextHasRange ? 'range' : '',
            fromDate,
            toDate: value.toDate,
          });
        }}
        className="h-8 rounded-sm border border-border bg-surface px-2 text-xs text-fg"
      />
      <span className="text-[11px] text-fg-muted">to</span>
      <input
        type="date"
        aria-label={toAriaLabel}
        title="To date"
        value={value.toDate}
        onChange={(e) => {
          const toDate = e.target.value;
          const nextHasRange = Boolean(value.fromDate || toDate);
          onChange({
            preset: nextHasRange ? 'range' : '',
            fromDate: value.fromDate,
            toDate,
          });
        }}
        className="h-8 rounded-sm border border-border bg-surface px-2 text-xs text-fg"
      />
    </div>
  );
}
