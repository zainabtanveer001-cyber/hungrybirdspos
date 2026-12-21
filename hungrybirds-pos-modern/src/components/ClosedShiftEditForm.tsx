import { useState } from 'react';
import { ChevronLeft, RefreshCw, Save } from 'lucide-react';
import { formatAmount } from '../lib/format';
import { computeDrawerVariance, recalculateShiftTotalsFromSales } from '../lib/shift';
import type { ClosedShiftRecord, UpdateClosedShiftInput } from '../lib/shift';
import type { Sale } from '../lib/db/types';

/** Formats an ISO timestamp for `<input type="datetime-local">` in local time (no UTC shift). */
function isoToLocalDateTimeInput(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const yyyy = String(d.getFullYear()).padStart(4, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}T${hh}:${min}`;
}

/** Parses a local `<input type="datetime-local">` string back to ISO, keeping seconds if unchanged. */
function localDateTimeInputToIso(value: string, fallbackIso: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  if (value.trim() === isoToLocalDateTimeInput(fallbackIso)) {
    return fallbackIso;
  }
  const d = new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    0,
    0,
  );
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function ClosedShiftEditForm({
  shift,
  allSales = [],
  saving = false,
  onCancel,
  onSave,
}: {
  shift: ClosedShiftRecord;
  allSales?: Sale[];
  saving?: boolean;
  onCancel: () => void;
  onSave: (patch: UpdateClosedShiftInput) => Promise<void>;
}) {
  const [startedInput, setStartedInput] = useState(() => isoToLocalDateTimeInput(shift.startedAt));
  const [closedInput, setClosedInput] = useState(() => isoToLocalDateTimeInput(shift.closedAt));
  const [openedBy, setOpenedBy] = useState(shift.openedBy ?? '');
  const [closedBy, setClosedBy] = useState(shift.closedBy ?? '');
  const [openingCash, setOpeningCash] = useState(String(shift.openingCash ?? 0));
  const [countedCash, setCountedCash] = useState(String(shift.countedCash ?? 0));
  const [totalSales, setTotalSales] = useState(String(shift.totalSales ?? 0));
  const [orderCount, setOrderCount] = useState(String(shift.orderCount ?? 0));
  const [netCash, setNetCash] = useState(String(shift.netCash ?? 0));
  const [cardCollected, setCardCollected] = useState(String(shift.cardCollected ?? 0));
  const [onlineCollected, setOnlineCollected] = useState(String(shift.onlineCollected ?? 0));
  const [recalcExtra, setRecalcExtra] = useState<
    Pick<
      UpdateClosedShiftInput,
      'dineIn' | 'takeaway' | 'delivery' | 'totalDiscounts' | 'discountedOrderCount' | 'uniqueCustomerCount'
    >
  >({});
  const [recalcMsg, setRecalcMsg] = useState('');
  const [note, setNote] = useState(shift.note ?? '');
  const [error, setError] = useState('');

  const parsedOpening = Math.max(0, Number(openingCash) || 0);
  const parsedCounted = Math.max(0, Number(countedCash) || 0);
  const parsedTotalSales = Math.max(0, Number(totalSales) || 0);
  const parsedNetCash = Math.max(0, Number(netCash) || 0);
  const previewExpected = Math.round((parsedOpening + parsedNetCash) * 100) / 100;
  const previewVariance = computeDrawerVariance(previewExpected, parsedCounted);
  const hasProfitTracking =
    shift.consumedCost !== undefined || shift.grossProfit !== undefined || shift.netProfit !== undefined;
  const previewProfit = hasProfitTracking
    ? Math.round((parsedTotalSales - (Number(shift.consumedCost) || 0) - (Number(shift.shiftExpenses) || 0)) * 100) / 100
    : undefined;

  function handleRecalculateFromOrders() {
    setError('');
    setRecalcMsg('');
    const nextStart = localDateTimeInputToIso(startedInput, shift.startedAt) ?? shift.startedAt;
    const nextClose = localDateTimeInputToIso(closedInput, shift.closedAt) ?? shift.closedAt;
    const calc = recalculateShiftTotalsFromSales(
      {
        ...shift,
        startedAt: nextStart,
        closedAt: nextClose,
        openingCash: parsedOpening,
        countedCash: parsedCounted,
      },
      allSales,
    );
    if (calc.matchedOrders === 0) {
      setRecalcMsg(
        'No linked orders found in this shift window — figures were left unchanged. Adjust times or edit totals manually.',
      );
      return;
    }
    setTotalSales(String(calc.totalSales));
    setOrderCount(String(calc.orderCount));
    setNetCash(String(calc.netCash));
    setCardCollected(String(calc.cardCollected));
    setOnlineCollected(String(calc.onlineCollected));
    setRecalcExtra({
      dineIn: calc.dineIn,
      takeaway: calc.takeaway,
      delivery: calc.delivery,
      totalDiscounts: calc.totalDiscounts,
      discountedOrderCount: calc.discountedOrderCount,
      uniqueCustomerCount: calc.uniqueCustomerCount,
    });
    setRecalcMsg(
      `Recalculated from ${calc.matchedOrders} ${calc.matchedOrders === 1 ? 'order' : 'orders'} (${formatAmount(calc.totalSales)}). Click Save Changes to apply.`,
    );
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    const nextStart = localDateTimeInputToIso(startedInput, shift.startedAt);
    const nextClose = localDateTimeInputToIso(closedInput, shift.closedAt);
    if (!nextStart || !nextClose) {
      setError('Enter valid start and close date/time values.');
      return;
    }
    if (Date.parse(nextClose) < Date.parse(nextStart)) {
      setError('Shift close time cannot be earlier than start time.');
      return;
    }
    if (!closedBy.trim()) {
      setError('Closed by name is required.');
      return;
    }

    const numericChecks: Array<[string, string, number]> = [
      ['Opening cash', openingCash, Number(openingCash)],
      ['Counted drawer cash', countedCash, Number(countedCash)],
      ['Total sales', totalSales, Number(totalSales)],
      ['Order count', orderCount, Number(orderCount)],
      ['Net cash', netCash, Number(netCash)],
      ['Card collected', cardCollected, Number(cardCollected)],
      ['Online collected', onlineCollected, Number(onlineCollected)],
    ];
    for (const [label, raw, num] of numericChecks) {
      if (raw.trim() === '' || !Number.isFinite(num) || num < 0) {
        setError(`${label} must be zero or a positive amount.`);
        return;
      }
    }

    try {
      await onSave({
        startedAt: nextStart,
        closedAt: nextClose,
        openedBy: openedBy.trim(),
        closedBy: closedBy.trim(),
        openingCash: Number(openingCash),
        countedCash: Number(countedCash),
        totalSales: Number(totalSales),
        orderCount: Math.floor(Number(orderCount)),
        netCash: Number(netCash),
        cardCollected: Number(cardCollected),
        onlineCollected: Number(onlineCollected),
        ...recalcExtra,
        note: note.trim(),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save shift changes.');
    }
  }

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#e0edff]">
        <button
          type="button"
          disabled={saving}
          onClick={onCancel}
          className="inline-flex items-center gap-1 px-3 min-h-9 rounded-[8px] border border-[#788991] bg-white hover:bg-[#eff6ff] text-xs font-semibold text-[#273238] disabled:opacity-50 transition"
        >
          <ChevronLeft className="w-3.5 h-3.5" aria-hidden /> Cancel
        </button>
        <span className="text-[11px] font-semibold text-[#526066]">Owner Only · ID: {shift.id}</span>
      </div>

      <p className="text-xs text-[#526066] bg-[#f8fafd] border border-[#e0edff] rounded-xl p-3">
        Edit shift totals, payment tenders, drawer cash, staff names, timing, or closing note. Individual orders &amp; customers are never deleted.
      </p>

      {error && (
        <div role="alert" className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
        <div>
          <label htmlFor="editShiftStart" className="block font-semibold text-[#273238] mb-1">
            Shift start time
          </label>
          <input
            id="editShiftStart"
            type="datetime-local"
            required
            disabled={saving}
            value={startedInput}
            onChange={(e) => setStartedInput(e.target.value)}
            className="w-full h-9 px-2.5 border border-[#788991] rounded-[8px] bg-white text-[#000000] focus:outline-none focus:ring-2 focus:ring-[#2941e0]"
          />
        </div>
        <div>
          <label htmlFor="editShiftClose" className="block font-semibold text-[#273238] mb-1">
            Shift close time
          </label>
          <input
            id="editShiftClose"
            type="datetime-local"
            required
            disabled={saving}
            value={closedInput}
            onChange={(e) => setClosedInput(e.target.value)}
            className="w-full h-9 px-2.5 border border-[#788991] rounded-[8px] bg-white text-[#000000] focus:outline-none focus:ring-2 focus:ring-[#2941e0]"
          />
        </div>
        <div>
          <label htmlFor="editShiftOpenedBy" className="block font-semibold text-[#273238] mb-1">
            Opened by
          </label>
          <input
            id="editShiftOpenedBy"
            type="text"
            disabled={saving}
            value={openedBy}
            placeholder="Optional"
            onChange={(e) => setOpenedBy(e.target.value)}
            className="w-full h-9 px-2.5 border border-[#788991] rounded-[8px] bg-white text-[#000000] focus:outline-none focus:ring-2 focus:ring-[#2941e0]"
          />
        </div>
        <div>
          <label htmlFor="editShiftClosedBy" className="block font-semibold text-[#273238] mb-1">
            Closed by *
          </label>
          <input
            id="editShiftClosedBy"
            type="text"
            required
            disabled={saving}
            value={closedBy}
            onChange={(e) => setClosedBy(e.target.value)}
            className="w-full h-9 px-2.5 border border-[#788991] rounded-[8px] bg-white text-[#000000] focus:outline-none focus:ring-2 focus:ring-[#2941e0]"
          />
        </div>
      </div>

      <section className="p-3 rounded-xl border border-[#d6e4ff] bg-[#f8fafd] space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-bold uppercase tracking-wide text-[#273238]">
            Sales &amp; Payments
          </span>
          <button
            type="button"
            disabled={saving}
            onClick={handleRecalculateFromOrders}
            className="inline-flex items-center gap-1 px-2.5 h-8 rounded-[8px] border border-[#2941e0] bg-white hover:bg-[#eff6ff] text-[11px] font-semibold text-[#2941e0] disabled:opacity-50 transition"
          >
            <RefreshCw className="w-3 h-3" aria-hidden />
            Recalculate from orders
          </button>
        </div>

        {recalcMsg && (
          <p className="text-[11px] font-medium text-[#1f35c4] bg-[#eff6ff] border border-[#c7d9ff] rounded-lg px-2.5 py-1.5">
            {recalcMsg}
          </p>
        )}

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
          <div>
            <label htmlFor="editShiftTotalSales" className="block font-semibold text-[#273238] mb-1">
              Total sales (Rs)
            </label>
            <input
              id="editShiftTotalSales"
              type="number"
              min={0}
              step="any"
              required
              disabled={saving}
              value={totalSales}
              onChange={(e) => setTotalSales(e.target.value)}
              className="w-full h-9 px-2.5 border border-[#788991] rounded-[8px] bg-white text-[#000000] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#2941e0]"
            />
          </div>
          <div>
            <label htmlFor="editShiftOrderCount" className="block font-semibold text-[#273238] mb-1">
              Order count
            </label>
            <input
              id="editShiftOrderCount"
              type="number"
              min={0}
              step={1}
              required
              disabled={saving}
              value={orderCount}
              onChange={(e) => setOrderCount(e.target.value)}
              className="w-full h-9 px-2.5 border border-[#788991] rounded-[8px] bg-white text-[#000000] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#2941e0]"
            />
          </div>
          <div>
            <label htmlFor="editShiftNetCash" className="block font-semibold text-[#273238] mb-1">
              Net cash (Rs)
            </label>
            <input
              id="editShiftNetCash"
              type="number"
              min={0}
              step="any"
              required
              disabled={saving}
              value={netCash}
              onChange={(e) => setNetCash(e.target.value)}
              className="w-full h-9 px-2.5 border border-[#788991] rounded-[8px] bg-white text-[#000000] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#2941e0]"
            />
          </div>
          <div>
            <label htmlFor="editShiftCard" className="block font-semibold text-[#273238] mb-1">
              Card (Rs)
            </label>
            <input
              id="editShiftCard"
              type="number"
              min={0}
              step="any"
              required
              disabled={saving}
              value={cardCollected}
              onChange={(e) => setCardCollected(e.target.value)}
              className="w-full h-9 px-2.5 border border-[#788991] rounded-[8px] bg-white text-[#000000] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#2941e0]"
            />
          </div>
          <div>
            <label htmlFor="editShiftOnline" className="block font-semibold text-[#273238] mb-1">
              Online (Rs)
            </label>
            <input
              id="editShiftOnline"
              type="number"
              min={0}
              step="any"
              required
              disabled={saving}
              value={onlineCollected}
              onChange={(e) => setOnlineCollected(e.target.value)}
              className="w-full h-9 px-2.5 border border-[#788991] rounded-[8px] bg-white text-[#000000] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#2941e0]"
            />
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
        <div>
          <label htmlFor="editShiftOpeningCash" className="block font-semibold text-[#273238] mb-1">
            Opening cash (Rs)
          </label>
          <input
            id="editShiftOpeningCash"
            type="number"
            min={0}
            step="any"
            required
            disabled={saving}
            value={openingCash}
            onChange={(e) => setOpeningCash(e.target.value)}
            className="w-full h-9 px-2.5 border border-[#788991] rounded-[8px] bg-white text-[#000000] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#2941e0]"
          />
        </div>
        <div>
          <label htmlFor="editShiftCountedCash" className="block font-semibold text-[#273238] mb-1">
            Counted drawer cash (Rs)
          </label>
          <input
            id="editShiftCountedCash"
            type="number"
            min={0}
            step="any"
            required
            disabled={saving}
            value={countedCash}
            onChange={(e) => setCountedCash(e.target.value)}
            className="w-full h-9 px-2.5 border border-[#788991] rounded-[8px] bg-white text-[#000000] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#2941e0]"
          />
        </div>
      </div>

      <div className={`grid gap-2 text-center text-xs tabular-nums ${previewProfit !== undefined ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'}`}>
        <div className="rounded-[10px] border border-[#e0edff] bg-[#f8fafd] p-2.5">
          <span className="block text-[11px] text-[#526066]">Total sales</span>
          <strong className="text-[#000000]">{formatAmount(parsedTotalSales)}</strong>
        </div>
        <div className="rounded-[10px] border border-[#e0edff] bg-[#eff6ff] p-2.5">
          <span className="block text-[11px] text-[#526066]">Expected drawer</span>
          <strong className="text-[#2941e0]">{formatAmount(previewExpected)}</strong>
        </div>
        <div
          className={`rounded-[10px] border p-2.5 ${
            previewVariance.status === 'EXACT'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : previewVariance.status === 'OVER'
                ? 'bg-[#eff6ff] border-[#c7d9ff] text-[#2941e0]'
                : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          <span className="block text-[11px]">New variance</span>
          <strong>
            {previewVariance.status === 'EXACT'
              ? 'Exact match'
              : previewVariance.status === 'OVER'
                ? `+${formatAmount(previewVariance.variance)} Over`
                : `-${formatAmount(Math.abs(previewVariance.variance))} Short`}
          </strong>
        </div>
        {previewProfit !== undefined && (
          <div
            className={`rounded-[10px] border p-2.5 ${
              previewProfit >= 0
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-red-50 border-red-200 text-red-700'
            }`}
          >
            <span className="block text-[11px]">Updated profit</span>
            <strong>{formatAmount(previewProfit)}</strong>
          </div>
        )}
      </div>

      <div className="text-xs">
        <label htmlFor="editShiftNote" className="block font-semibold text-[#273238] mb-1">
          Closing note (optional)
        </label>
        <input
          id="editShiftNote"
          type="text"
          disabled={saving}
          value={note}
          placeholder="Correction or handover note…"
          onChange={(e) => setNote(e.target.value)}
          className="w-full h-9 px-2.5 border border-[#788991] rounded-[8px] bg-white text-[#000000] focus:outline-none focus:ring-2 focus:ring-[#2941e0]"
        />
      </div>

      <div className="flex justify-end gap-2 pt-2 border-t border-[#e0edff]">
        <button
          type="button"
          disabled={saving}
          onClick={onCancel}
          className="px-4 h-10 rounded-[8px] border border-[#788991] bg-white hover:bg-[#eff6ff] text-xs font-semibold text-[#000000] disabled:opacity-50 transition"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-1.5 px-4 h-10 rounded-[8px] bg-[#2941e0] hover:bg-[#1f35c4] text-white text-xs font-semibold disabled:opacity-50 transition"
        >
          <Save className="w-3.5 h-3.5" aria-hidden />
          {saving ? 'Saving…' : 'Save Changes'}
        </button>
      </div>
    </form>
  );
}
