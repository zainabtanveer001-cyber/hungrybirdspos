import { useEffect, useState } from 'react';
import { getPnlForFilter } from '../lib/analytics';
import { defaultAnalyticsFilter } from '../lib/analyticsFilter';
import type { AnalyticsTimeFilter } from '../lib/analyticsFilter';
import { getClosedShiftReports, getShiftStart } from '../lib/shift';
import { isSyncEnabled, syncShiftState } from '../lib/sync';
import { useLive } from '../lib/useLive';
import { formatAmount } from '../lib/format';
import { AnalyticsFilterBar } from './AnalyticsFilterBar';
import { Modal } from './Modal';

export function ProfitLossModal({
  onClose,
  initialFilter,
}: {
  onClose: () => void;
  initialFilter?: AnalyticsTimeFilter;
}) {
  const [filter, setFilter] = useState<AnalyticsTimeFilter>(
    () => initialFilter ?? defaultAnalyticsFilter(),
  );
  const closedShifts = useLive(() => getClosedShiftReports(), []) ?? [];
  const currentShiftStart = useLive(() => getShiftStart(), []) ?? '';
  const report = useLive(() => getPnlForFilter(filter), [filter]) ?? null;

  useEffect(() => {
    if (isSyncEnabled()) {
      void syncShiftState();
    }
  }, []);

  const net = report?.net ?? 0;

  return (
    <Modal title="Profit & Loss" onClose={onClose} wide>
      <div className="space-y-4">
        <AnalyticsFilterBar
          filter={filter}
          onChange={setFilter}
          currentShiftStart={currentShiftStart}
          closedShifts={closedShifts}
        />

        {report && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-xl bg-[#eff6ff]/70 border border-[#c7d9ff] text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-bold uppercase tracking-wide text-[#2941e0] text-[11px]">
                Viewing:
              </span>
              <span className="font-semibold text-[#000000]">{report.windowLabel}</span>
              {report.windowDetail && (
                <span className="text-[#526066]">· {report.windowDetail}</span>
              )}
            </div>
            {report.crossesMidnight && (
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-amber-50 border border-amber-300 text-amber-900 text-[11px] font-semibold">
                Crosses midnight (+1 day)
              </span>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200">
            <p className="text-[11px] font-bold uppercase tracking-wide text-emerald-800">Sales</p>
            <p className="font-display text-lg font-bold text-emerald-900 tabular-nums mt-0.5">{formatAmount(report?.sales ?? 0)}</p>
            <p className="text-xs text-emerald-800 mt-0.5 tabular-nums">{report?.orderCount ?? 0} orders</p>
          </div>
          <div className="p-3.5 rounded-2xl bg-red-50 border border-red-200">
            <p className="text-[11px] font-bold uppercase tracking-wide text-red-800">Inventory cost (COGS)</p>
            <p className="font-display text-lg font-bold text-red-800 tabular-nums mt-0.5">{formatAmount(report?.cogs ?? 0)}</p>
            <p className="text-xs text-red-700 mt-0.5">Live in shift · locked at close</p>
          </div>
          <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-300">
            <p className="text-[11px] font-bold uppercase tracking-wide text-amber-900">Approved expenses</p>
            <p className="font-display text-lg font-bold text-amber-900 tabular-nums mt-0.5">{formatAmount(report?.expenses ?? 0)}</p>
            <p className="text-xs text-amber-900 mt-0.5">Pending excluded</p>
          </div>
          <div className={`p-3.5 rounded-2xl border ${net < 0 ? 'bg-red-50 border-red-300' : 'bg-[#eff6ff] border-[#e0edff]'}`}>
            <p className={`text-[11px] font-bold uppercase tracking-wide ${net < 0 ? 'text-red-800' : 'text-[#2941e0]'}`}>
              Net {net < 0 ? 'loss' : 'profit'}
            </p>
            <p className={`font-display text-lg font-bold tabular-nums mt-0.5 ${net < 0 ? 'text-red-700' : 'text-[#000000]'}`}>
              {formatAmount(net)}
            </p>
            <p className={`text-xs mt-0.5 ${net < 0 ? 'text-red-700' : 'text-[#526066]'}`}>Sales − COGS − expenses</p>
          </div>
        </div>

        <div className="rounded-2xl border border-[#e0edff] bg-[#f8fafd] p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-display text-xs font-bold uppercase tracking-wide text-[#273238]">
              Instant Price Profit &amp; Loss
            </h3>
            <span className="text-xs text-[#526066] tabular-nums">
              {report?.priceOverrides?.adjustedLineCount ?? 0}{' '}
              {(report?.priceOverrides?.adjustedLineCount ?? 0) === 1 ? 'item' : 'items'} across{' '}
              {report?.priceOverrides?.adjustedOrderCount ?? 0}{' '}
              {(report?.priceOverrides?.adjustedOrderCount ?? 0) === 1 ? 'order' : 'orders'}
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200">
              <p className="text-[11px] font-semibold text-emerald-800">Price Profit (above menu)</p>
              <p className="font-display text-base font-bold text-emerald-900 tabular-nums mt-0.5">
                +{formatAmount(report?.priceOverrides?.profit ?? 0)}
              </p>
            </div>
            <div className="p-2.5 rounded-xl bg-red-50 border border-red-200">
              <p className="text-[11px] font-semibold text-red-800">Price Loss (below menu)</p>
              <p className="font-display text-base font-bold text-red-700 tabular-nums mt-0.5">
                -{formatAmount(report?.priceOverrides?.loss ?? 0)}
              </p>
            </div>
            <div className="p-2.5 rounded-xl bg-white border border-[#e0edff]">
              <p className="text-[11px] font-semibold text-[#526066]">Net Price Variance</p>
              <p
                className={`font-display text-base font-bold tabular-nums mt-0.5 ${
                  (report?.priceOverrides?.net ?? 0) > 0
                    ? 'text-emerald-800'
                    : (report?.priceOverrides?.net ?? 0) < 0
                      ? 'text-red-700'
                      : 'text-[#000000]'
                }`}
              >
                {(report?.priceOverrides?.net ?? 0) > 0
                  ? `+${formatAmount(report?.priceOverrides?.net ?? 0)}`
                  : formatAmount(report?.priceOverrides?.net ?? 0)}
              </p>
            </div>
          </div>
          <p className="text-[11px] text-[#526066]">
            Already reflected in Sales and Net Profit above (tracked separately without double-counting).
          </p>
        </div>

        <p className="text-xs text-[#526066] leading-relaxed">
          Ingredient costs for the active shift update live on the go whenever you update inventory unit costs
          or reduce stock, and lock automatically when the shift is closed.
        </p>
      </div>
    </Modal>
  );
}
