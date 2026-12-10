export type DateFilterPreset =
  '' | 'today' | 'yesterday' | '1' | '3' | '7' | '14' | '30' | '90' | 'range';

export interface DateFilterBounds {
  from?: string;
  to?: string;
  fromMs?: number;
  toMs?: number;
}

export interface TimelineFilterValue {
  preset: DateFilterPreset;
  fromDate: string;
  toDate: string;
}

export const EMPTY_TIMELINE_FILTER: TimelineFilterValue = {
  preset: '',
  fromDate: '',
  toDate: '',
};

/**
 * Computes ISO and epoch bounds in local browser time for Today, Yesterday,
 * rolling windows, or a custom From -> To date timeline.
 */
export function computeTimelineBounds(
  value: TimelineFilterValue,
  nowMs: number = Date.now(),
): DateFilterBounds {
  const { preset, fromDate, toDate } = value;
  if (!preset) return {};

  if (preset === 'today') {
    const start = new Date(nowMs);
    start.setHours(0, 0, 0, 0);
    const end = new Date(nowMs);
    end.setHours(23, 59, 59, 999);
    return {
      from: start.toISOString(),
      to: end.toISOString(),
      fromMs: start.getTime(),
      toMs: end.getTime(),
    };
  }

  if (preset === 'yesterday') {
    const start = new Date(nowMs);
    start.setDate(start.getDate() - 1);
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setHours(23, 59, 59, 999);
    return {
      from: start.toISOString(),
      to: end.toISOString(),
      fromMs: start.getTime(),
      toMs: end.getTime(),
    };
  }

  if (preset === 'range') {
    const bounds: DateFilterBounds = {};
    if (/^\d{4}-\d{2}-\d{2}$/.test(fromDate)) {
      const start = new Date(`${fromDate}T00:00:00`);
      if (!Number.isNaN(start.getTime())) {
        bounds.from = start.toISOString();
        bounds.fromMs = start.getTime();
      }
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(toDate)) {
      const end = new Date(`${toDate}T23:59:59.999`);
      if (!Number.isNaN(end.getTime())) {
        bounds.to = end.toISOString();
        bounds.toMs = end.getTime();
      }
    }
    return bounds;
  }

  const days = Number(preset);
  if (!Number.isFinite(days) || days <= 0) return {};
  const fromMs = nowMs - days * 86_400_000;
  return {
    from: new Date(fromMs).toISOString(),
    fromMs,
  };
}

export function isTimelineFilterActive(value: TimelineFilterValue): boolean {
  return Boolean(value.preset && (value.preset !== 'range' || value.fromDate || value.toDate));
}

export function matchesTimestampBounds(
  iso: string | null | undefined,
  bounds: DateFilterBounds,
): boolean {
  if (bounds.fromMs === undefined && bounds.toMs === undefined) return true;
  if (!iso) return false;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return false;
  if (bounds.fromMs !== undefined && ts < bounds.fromMs) return false;
  if (bounds.toMs !== undefined && ts > bounds.toMs) return false;
  return true;
}
