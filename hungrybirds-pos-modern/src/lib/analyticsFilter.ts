import type { Bucket } from './analytics';
import type { Sale } from './db/types';
import { formatAmount } from './format';
import { isActiveSale } from './orderSearch';
import { getCurrentShiftSales, getSalesForShift } from './shift';
import type { ClosedShiftRecord } from './shift';

export type QuickPreset = 'today' | 'yesterday' | 'week' | 'month';

export type AnalyticsTimeFilter =
  | { mode: 'shift'; shiftId: 'CURRENT' | string }
  | { mode: 'day'; date: string; fromTime?: string; toTime?: string }
  | { mode: 'range'; startDate: string; endDate: string }
  | { mode: 'quick'; preset: QuickPreset };

export interface ResolvedTimeWindow {
  kind: 'current-shift' | 'closed-shift' | 'window';
  from: number;
  to: number;
  label: string;
  detail: string;
  caption: string;
  crossesMidnight: boolean;
  shift?: ClosedShiftRecord;
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Formats a Date as local YYYY-MM-DD (never UTC-shifted). */
export function toLocalDateIso(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Shifts a YYYY-MM-DD local date string forward/backward by `deltaDays`. */
export function shiftLocalDateIso(dateStr: string, deltaDays: number): string {
  const parts = dateStr.split('-').map(Number);
  const base =
    parts.length === 3 && parts.every(Number.isFinite)
      ? new Date(parts[0], parts[1] - 1, parts[2])
      : new Date();
  base.setDate(base.getDate() + deltaDays);
  return toLocalDateIso(base);
}

/** Opens Sales Analytics and Profit & Loss on Current Active Shift by default. */
export function defaultAnalyticsFilter(): AnalyticsTimeFilter {
  return { mode: 'shift', shiftId: 'CURRENT' };
}

/** Parses an `<input type="time">` value (`HH:MM`) into minutes since midnight (`0..1439`), or `null`. */
export function parseTimeMinutes(timeStr?: string): number | null {
  if (!timeStr) return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(timeStr.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return null;
  }
  return h * 60 + m;
}

/** True when both clock times are set and `toTime` is strictly earlier than `fromTime` (overnight shift/window). */
export function isOvernightTimeWindow(fromTime?: string, toTime?: string): boolean {
  const startMin = parseTimeMinutes(fromTime);
  const endMin = parseTimeMinutes(toTime);
  return startMin !== null && endMin !== null && endMin < startMin;
}

/** Formats minutes since midnight (`0..1439`) cleanly as 12-hour clock (`6:00 PM`). */
export function formatClock12h(minutes: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.floor(minutes)));
  const h24 = Math.floor(clamped / 60);
  const mins = clamped % 60;
  const suffix = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(mins).padStart(2, '0')} ${suffix}`;
}

/** Formats an ISO timestamp as concise local date + 12h time (e.g. `12 Dec, 5:00 PM`). */
export function formatShortDateTime(isoStamp: string): string {
  const d = new Date(isoStamp);
  if (Number.isNaN(d.getTime())) return String(isoStamp || 'Not started');
  const day = d.getDate();
  const mon = MONTHS_SHORT[d.getMonth()] || 'Jan';
  const clock = formatClock12h(d.getHours() * 60 + d.getMinutes());
  return `${day} ${mon}, ${clock}`;
}

function formatReadableLocalDate(y: number, mZeroBased: number, d: number, includeYear = true): string {
  const mon = MONTHS_SHORT[mZeroBased] || 'Jan';
  return includeYear ? `${d} ${mon} ${y}` : `${d} ${mon}`;
}

function parseYmd(dateStr: string, fallback: Date): { y: number; m: number; d: number } {
  const parts = String(dateStr || '').split('-').map(Number);
  if (parts.length === 3 && parts.every(Number.isFinite) && parts[1] >= 1 && parts[1] <= 12 && parts[2] >= 1 && parts[2] <= 31) {
    return { y: parts[0], m: parts[1], d: parts[2] };
  }
  return { y: fallback.getFullYear(), m: fallback.getMonth() + 1, d: fallback.getDate() };
}

/** Builds a clean dropdown label for archived shifts with start/end times, orders, and net sales. */
export function formatShiftOptionLabel(shift: ClosedShiftRecord): string {
  const orders = Number(shift.orderCount) || 0;
  const amount = formatAmount(Number(shift.totalSales) || 0).replaceAll('\u00a0', ' ');
  return `${formatShortDateTime(shift.startedAt)} → ${formatShortDateTime(shift.closedAt)} · ${orders} ${orders === 1 ? 'order' : 'orders'} · ${amount}`;
}

/** Resolves any Shift / Day+Time / Date Range / Quick filter into exact local timestamps & labels. */
export function resolveAnalyticsTimeWindow(
  filter: AnalyticsTimeFilter,
  ctx: { currentShiftStart: string; closedShifts: ClosedShiftRecord[]; now?: Date },
): ResolvedTimeWindow {
  const now = ctx.now ?? new Date();

  if (filter.mode === 'shift') {
    if (filter.shiftId !== 'CURRENT') {
      const found = ctx.closedShifts.find((s) => s.id === filter.shiftId);
      if (found) {
        const startMs = new Date(found.startedAt).getTime();
        const endMs = new Date(found.closedAt).getTime();
        const from = Number.isFinite(startMs) ? startMs : new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
        const to = Number.isFinite(endMs) ? Math.max(from + 60_000, endMs) : from + 3_600_000;
        const label = `${formatShortDateTime(found.startedAt)} → ${formatShortDateTime(found.closedAt)}`;
        const detail = found.closedBy ? `Closed by ${found.closedBy}` : 'Archived shift';
        return {
          kind: 'closed-shift',
          from,
          to,
          label,
          detail,
          caption: `Shift revenue · ${label}`,
          crossesMidnight:
            toLocalDateIso(new Date(from)) !== toLocalDateIso(new Date(to)),
          shift: found,
        };
      }
    }

    const parsedStart = new Date(ctx.currentShiftStart).getTime();
    const from = Number.isFinite(parsedStart)
      ? parsedStart
      : new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const to = Math.max(from + 3_600_000, now.getTime());
    const startedText = Number.isFinite(parsedStart)
      ? `Started ${formatShortDateTime(ctx.currentShiftStart)}`
      : 'Active shift';
    return {
      kind: 'current-shift',
      from,
      to,
      label: 'Current Active Shift',
      detail: startedText,
      caption: `Shift revenue · Current Active Shift (${startedText})`,
      crossesMidnight: false,
    };
  }

  if (filter.mode === 'day') {
    const { y, m, d } = parseYmd(filter.date, now);
    const dayTitle = formatReadableLocalDate(y, m - 1, d);
    const startMin = parseTimeMinutes(filter.fromTime);
    const endMin = parseTimeMinutes(filter.toTime);

    if (startMin === null && endMin === null) {
      const from = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
      const to = new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
      return {
        kind: 'window',
        from,
        to,
        label: dayTitle,
        detail: 'Full day (12:00 AM – 11:59 PM)',
        caption: `Hourly revenue · ${dayTitle}`,
        crossesMidnight: false,
      };
    }

    const effStart = startMin ?? 0;
    const effEnd = endMin ?? 23 * 60 + 59;
    const crossesMidnight = startMin !== null && endMin !== null && effEnd < effStart;
    const from = new Date(y, m - 1, d, Math.floor(effStart / 60), effStart % 60, 0, 0).getTime();
    const to = new Date(
      y,
      m - 1,
      d + (crossesMidnight ? 1 : 0),
      Math.floor(effEnd / 60),
      effEnd % 60,
      59,
      999,
    ).getTime();
    const detail = `${formatClock12h(effStart)} – ${formatClock12h(effEnd)}${crossesMidnight ? ' (+1 day)' : ''}`;
    return {
      kind: 'window',
      from,
      to,
      label: dayTitle,
      detail,
      caption: `Hourly revenue · ${dayTitle} (${detail})`,
      crossesMidnight,
    };
  }

  if (filter.mode === 'range') {
    const rawStart = parseYmd(filter.startDate, now);
    const rawEnd = parseYmd(filter.endDate, now);
    const startMs = new Date(rawStart.y, rawStart.m - 1, rawStart.d, 0, 0, 0, 0).getTime();
    const endMs = new Date(rawEnd.y, rawEnd.m - 1, rawEnd.d, 0, 0, 0, 0).getTime();
    const [s, e] = startMs <= endMs ? [rawStart, rawEnd] : [rawEnd, rawStart];
    const from = new Date(s.y, s.m - 1, s.d, 0, 0, 0, 0).getTime();
    const to = new Date(e.y, e.m - 1, e.d, 23, 59, 59, 999).getTime();
    const sameDay = s.y === e.y && s.m === e.m && s.d === e.d;
    const label = sameDay
      ? formatReadableLocalDate(s.y, s.m - 1, s.d)
      : `${formatReadableLocalDate(s.y, s.m - 1, s.d)} – ${formatReadableLocalDate(e.y, e.m - 1, e.d)}`;
    return {
      kind: 'window',
      from,
      to,
      label,
      detail: sameDay ? 'Single day' : 'Custom date range',
      caption: sameDay ? `Hourly revenue · ${label}` : `Daily revenue · ${label}`,
      crossesMidnight: false,
    };
  }

  // quick presets
  if (filter.preset === 'yesterday') {
    const yDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const from = new Date(yDate.getFullYear(), yDate.getMonth(), yDate.getDate(), 0, 0, 0, 0).getTime();
    const to = new Date(yDate.getFullYear(), yDate.getMonth(), yDate.getDate(), 23, 59, 59, 999).getTime();
    const label = `Yesterday (${formatReadableLocalDate(yDate.getFullYear(), yDate.getMonth(), yDate.getDate(), false)})`;
    return {
      kind: 'window',
      from,
      to,
      label,
      detail: 'Full day',
      caption: `Hourly revenue · ${label}`,
      crossesMidnight: false,
    };
  }

  if (filter.preset === 'week') {
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const weekday = startOfToday.getDay();
    const monday = new Date(
      startOfToday.getFullYear(),
      startOfToday.getMonth(),
      startOfToday.getDate() - (weekday === 0 ? 6 : weekday - 1),
      0,
      0,
      0,
      0,
    );
    const sunday = new Date(
      monday.getFullYear(),
      monday.getMonth(),
      monday.getDate() + 6,
      23,
      59,
      59,
      999,
    );
    return {
      kind: 'window',
      from: monday.getTime(),
      to: sunday.getTime(),
      label: 'This week',
      detail: `${formatReadableLocalDate(monday.getFullYear(), monday.getMonth(), monday.getDate(), false)} – ${formatReadableLocalDate(sunday.getFullYear(), sunday.getMonth(), sunday.getDate(), false)}`,
      caption: 'Daily revenue · this week',
      crossesMidnight: false,
    };
  }

  if (filter.preset === 'month') {
    const first = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    const last = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
    const monthLabel = now.toLocaleDateString('en-PK', { month: 'long', year: 'numeric' });
    return {
      kind: 'window',
      from: first.getTime(),
      to: last.getTime(),
      label: 'This month',
      detail: monthLabel,
      caption: `Daily revenue · ${monthLabel}`,
      crossesMidnight: false,
    };
  }

  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).getTime();
  const to = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime();
  const dateTitle = formatReadableLocalDate(now.getFullYear(), now.getMonth(), now.getDate(), false);
  return {
    kind: 'window',
    from,
    to,
    label: `Today (${dateTitle})`,
    detail: 'Full day',
    caption: `Hourly revenue · ${dateTitle}`,
    crossesMidnight: false,
  };
}

/** Generates hourly buckets for windows up to 48 hours and daily buckets for longer ranges. */
export function buildBucketsForWindow(window: ResolvedTimeWindow): {
  buckets: Bucket[];
  granularity: 'hourly' | 'daily';
} {
  const durationHours = Math.max(1, (window.to - window.from) / 3_600_000);

  if (durationHours <= 48) {
    const startDate = new Date(window.from);
    const firstHour = new Date(
      startDate.getFullYear(),
      startDate.getMonth(),
      startDate.getDate(),
      startDate.getHours(),
      0,
      0,
      0,
    ).getTime();
    const needed = Math.min(48, Math.max(2, Math.ceil((window.to - firstHour) / 3_600_000)));
    const spansMultipleDays = toLocalDateIso(new Date(window.from)) !== toLocalDateIso(new Date(window.to));

    const buckets: Bucket[] = Array.from({ length: needed }, (_, i) => {
      const start = firstHour + i * 3_600_000;
      const end = start + 3_600_000;
      const d = new Date(start);
      const hourLabel = d.toLocaleTimeString('en-PK', { hour: 'numeric' });
      const label =
        spansMultipleDays && d.getHours() === 0
          ? `${d.getDate()} ${MONTHS_SHORT[d.getMonth()] || 'Jan'}`
          : hourLabel;
      return { start, end, label, amount: 0, orders: 0 };
    });

    return { buckets, granularity: 'hourly' };
  }

  const startDate = new Date(window.from);
  const endDate = new Date(window.to);
  const firstDay = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate(), 0, 0, 0, 0);
  const lastDay = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate(), 0, 0, 0, 0);
  const totalDays = Math.min(
    366,
    Math.max(1, Math.round((lastDay.getTime() - firstDay.getTime()) / 86_400_000) + 1),
  );
  const useWeekday = totalDays <= 7;

  const buckets: Bucket[] = Array.from({ length: totalDays }, (_, i) => {
    const cur = new Date(firstDay.getFullYear(), firstDay.getMonth(), firstDay.getDate() + i, 0, 0, 0, 0);
    const next = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() + 1, 0, 0, 0, 0);
    const label = useWeekday
      ? cur.toLocaleDateString('en-PK', { weekday: 'short', day: 'numeric' })
      : totalDays > 35
        ? `${cur.getDate()} ${MONTHS_SHORT[cur.getMonth()] || 'Jan'}`
        : String(cur.getDate());
    return { start: cur.getTime(), end: next.getTime(), label, amount: 0, orders: 0 };
  });

  return { buckets, granularity: 'daily' };
}

/** Filters active sales accurately for Shift, Day+Time, Range, and Quick windows. */
export function filterSalesForResolvedWindow(
  sales: Sale[],
  window: ResolvedTimeWindow,
  currentShiftStart: string,
): Sale[] {
  if (window.kind === 'current-shift') {
    return getCurrentShiftSales(sales, currentShiftStart);
  }
  if (window.kind === 'closed-shift' && window.shift) {
    return getSalesForShift(sales, window.shift);
  }
  return sales.filter((sale) => {
    if (!isActiveSale(sale)) return false;
    const at = new Date(sale.timestamp).getTime();
    return Number.isFinite(at) && at >= window.from && at <= window.to;
  });
}
