import { Calendar, ChevronLeft, ChevronRight, Clock, Layers } from 'lucide-react';
import {
  formatShiftOptionLabel,
  formatShortDateTime,
  isOvernightTimeWindow,
  shiftLocalDateIso,
  toLocalDateIso,
} from '../lib/analyticsFilter';
import type { AnalyticsTimeFilter, QuickPreset } from '../lib/analyticsFilter';
import type { ClosedShiftRecord } from '../lib/shift';

export interface AnalyticsFilterBarProps {
  filter: AnalyticsTimeFilter;
  onChange: (next: AnalyticsTimeFilter) => void;
  currentShiftStart: string;
  closedShifts: ClosedShiftRecord[];
}

const MODE_OPTIONS: ReadonlyArray<{ mode: AnalyticsTimeFilter['mode']; label: string }> = [
  { mode: 'shift', label: 'By Shift' },
  { mode: 'day', label: 'By Day' },
  { mode: 'range', label: 'Date Range' },
  { mode: 'quick', label: 'Quick' },
];

const QUICK_OPTIONS: ReadonlyArray<{ preset: QuickPreset; label: string }> = [
  { preset: 'today', label: 'Today' },
  { preset: 'yesterday', label: 'Yesterday' },
  { preset: 'week', label: 'This week' },
  { preset: 'month', label: 'This month' },
];

/**
 * Shared 4-mode Day, Clock-Time, Date Range, and Shift filter toolbar
 * used by both Sales Analytics and Profit & Loss modals.
 */
export function AnalyticsFilterBar({
  filter,
  onChange,
  currentShiftStart,
  closedShifts,
}: AnalyticsFilterBarProps) {
  function switchMode(nextMode: AnalyticsTimeFilter['mode']) {
    if (nextMode === filter.mode) return;
    const today = toLocalDateIso();
    if (nextMode === 'shift') {
      onChange({ mode: 'shift', shiftId: 'CURRENT' });
    } else if (nextMode === 'day') {
      onChange({ mode: 'day', date: today });
    } else if (nextMode === 'range') {
      onChange({ mode: 'range', startDate: today, endDate: today });
    } else {
      onChange({ mode: 'quick', preset: 'today' });
    }
  }

  const todayIso = toLocalDateIso();
  const yesterdayIso = shiftLocalDateIso(todayIso, -1);
  const overnight = filter.mode === 'day' && isOvernightTimeWindow(filter.fromTime, filter.toTime);

  return (
    <div className="p-3 rounded-2xl bg-[#f8fafd] border border-[#e0edff] space-y-2.5">
      <div
        role="group"
        aria-label="Filter report by"
        className="flex flex-wrap items-center gap-1.5"
      >
        {MODE_OPTIONS.map((opt) => {
          const active = filter.mode === opt.mode;
          return (
            <button
              key={opt.mode}
              type="button"
              aria-pressed={active}
              onClick={() => switchMode(opt.mode)}
              className={`px-3 min-h-8 rounded-[8px] text-xs font-semibold border transition inline-flex items-center gap-1.5 ${
                active
                  ? 'bg-[#2941e0] text-white border-[#2941e0]'
                  : 'bg-white text-[#273238] border-[#d4d4d8] hover:bg-[#eff6ff] hover:border-[#2941e0]'
              }`}
            >
              {opt.mode === 'shift' && <Layers className="w-3.5 h-3.5" aria-hidden />}
              {opt.mode === 'day' && <Calendar className="w-3.5 h-3.5" aria-hidden />}
              {opt.label}
            </button>
          );
        })}
      </div>

      {filter.mode === 'shift' && (
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={filter.shiftId}
            onChange={(e) => onChange({ mode: 'shift', shiftId: e.target.value })}
            aria-label="Select shift"
            className="flex-1 min-w-[220px] h-10 px-3 text-xs font-semibold rounded-[10px] border border-[#788991] bg-white text-[#000000] focus:outline-none focus:ring-2 focus:ring-[#2941e0] focus:border-[#2941e0]"
          >
            <option value="CURRENT">
              Current Active Shift
              {currentShiftStart ? ` (since ${formatShortDateTime(currentShiftStart)})` : ''}
            </option>
            {closedShifts.map((shift) => (
              <option key={shift.id} value={shift.id}>
                {formatShiftOptionLabel(shift)}
              </option>
            ))}
          </select>
          <span className="text-[11px] font-medium text-[#526066]">
            {closedShifts.length === 0
              ? 'No closed shifts yet'
              : `${closedShifts.length} archived ${closedShifts.length === 1 ? 'shift' : 'shifts'}`}
          </span>
        </div>
      )}

      {filter.mode === 'day' && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              aria-label="Previous day"
              onClick={() =>
                onChange({ ...filter, date: shiftLocalDateIso(filter.date, -1) })
              }
              className="w-9 h-10 rounded-[8px] border border-[#788991] bg-white hover:bg-[#eff6ff] hover:text-[#2941e0] text-[#273238] flex items-center justify-center transition"
            >
              <ChevronLeft className="w-4 h-4" aria-hidden />
            </button>
            <input
              type="date"
              value={filter.date}
              onChange={(e) => {
                if (e.target.value) onChange({ ...filter, date: e.target.value });
              }}
              aria-label="Select day"
              className="px-3 h-10 text-xs font-semibold border border-[#788991] rounded-[10px] bg-white text-[#000000] focus:outline-none focus:ring-2 focus:ring-[#2941e0] focus:border-[#2941e0]"
            />
            <button
              type="button"
              aria-label="Next day"
              onClick={() =>
                onChange({ ...filter, date: shiftLocalDateIso(filter.date, 1) })
              }
              className="w-9 h-10 rounded-[8px] border border-[#788991] bg-white hover:bg-[#eff6ff] hover:text-[#2941e0] text-[#273238] flex items-center justify-center transition"
            >
              <ChevronRight className="w-4 h-4" aria-hidden />
            </button>
            <button
              type="button"
              onClick={() => onChange({ ...filter, date: todayIso })}
              aria-pressed={filter.date === todayIso}
              className={`px-3 h-10 rounded-[8px] text-xs font-semibold border transition ${
                filter.date === todayIso
                  ? 'bg-[#eff6ff] text-[#2941e0] border-[#2941e0]'
                  : 'bg-white text-[#273238] border-[#d4d4d8] hover:bg-[#eff6ff]'
              }`}
            >
              Today
            </button>
            <button
              type="button"
              onClick={() => onChange({ ...filter, date: yesterdayIso })}
              aria-pressed={filter.date === yesterdayIso}
              className={`px-3 h-10 rounded-[8px] text-xs font-semibold border transition ${
                filter.date === yesterdayIso
                  ? 'bg-[#eff6ff] text-[#2941e0] border-[#2941e0]'
                  : 'bg-white text-[#273238] border-[#d4d4d8] hover:bg-[#eff6ff]'
              }`}
            >
              Yesterday
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#526066]">
              <Clock className="w-3.5 h-3.5" aria-hidden />
              Hours (optional):
            </span>
            <label className="inline-flex items-center gap-1.5 text-xs text-[#273238]">
              <span className="text-[11px] font-medium text-[#526066]">From</span>
              <input
                type="time"
                value={filter.fromTime ?? ''}
                onChange={(e) =>
                  onChange({ ...filter, fromTime: e.target.value || undefined })
                }
                aria-label="Start time"
                className="px-2.5 h-9 text-xs border border-[#788991] rounded-[8px] bg-white text-[#000000] focus:outline-none focus:ring-2 focus:ring-[#2941e0]"
              />
            </label>
            <label className="inline-flex items-center gap-1.5 text-xs text-[#273238]">
              <span className="text-[11px] font-medium text-[#526066]">To</span>
              <input
                type="time"
                value={filter.toTime ?? ''}
                onChange={(e) =>
                  onChange({ ...filter, toTime: e.target.value || undefined })
                }
                aria-label="End time"
                className="px-2.5 h-9 text-xs border border-[#788991] rounded-[8px] bg-white text-[#000000] focus:outline-none focus:ring-2 focus:ring-[#2941e0]"
              />
            </label>
            {(filter.fromTime || filter.toTime) && (
              <button
                type="button"
                onClick={() =>
                  onChange({ mode: 'day', date: filter.date })
                }
                className="px-2.5 h-9 text-xs font-semibold rounded-[8px] border border-[#d4d4d8] bg-white text-[#273238] hover:bg-[#eff6ff] hover:text-[#2941e0] transition"
              >
                Full day
              </button>
            )}
            {overnight && (
              <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-amber-50 border border-amber-300 text-amber-900 text-[11px] font-semibold">
                Crosses midnight (+1 day)
              </span>
            )}
          </div>
        </div>
      )}

      {filter.mode === 'range' && (
        <div className="flex flex-wrap items-end gap-2.5">
          <label className="block">
            <span className="block text-[11px] font-semibold text-[#526066] mb-1">From</span>
            <input
              type="date"
              value={filter.startDate}
              onChange={(e) => {
                if (e.target.value) onChange({ ...filter, startDate: e.target.value });
              }}
              aria-label="Report start date"
              className="px-3 h-10 text-xs font-semibold border border-[#788991] rounded-[10px] bg-white text-[#000000] focus:outline-none focus:ring-2 focus:ring-[#2941e0] focus:border-[#2941e0]"
            />
          </label>
          <label className="block">
            <span className="block text-[11px] font-semibold text-[#526066] mb-1">To</span>
            <input
              type="date"
              value={filter.endDate}
              onChange={(e) => {
                if (e.target.value) onChange({ ...filter, endDate: e.target.value });
              }}
              aria-label="Report end date"
              className="px-3 h-10 text-xs font-semibold border border-[#788991] rounded-[10px] bg-white text-[#000000] focus:outline-none focus:ring-2 focus:ring-[#2941e0] focus:border-[#2941e0]"
            />
          </label>
        </div>
      )}

      {filter.mode === 'quick' && (
        <div className="flex flex-wrap items-center gap-1.5">
          {QUICK_OPTIONS.map((opt) => {
            const active = filter.preset === opt.preset;
            return (
              <button
                key={opt.preset}
                type="button"
                aria-pressed={active}
                onClick={() => onChange({ mode: 'quick', preset: opt.preset })}
                className={`px-3.5 h-9 rounded-[8px] text-xs font-semibold border transition ${
                  active
                    ? 'bg-[#eff6ff] text-[#2941e0] border-[#2941e0]'
                    : 'bg-white text-[#273238] border-[#788991] hover:bg-[#eff6ff] hover:border-[#2941e0]'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
