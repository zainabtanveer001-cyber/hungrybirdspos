import { useState } from 'react';
import { RotateCcw, TrendingDown, TrendingUp } from 'lucide-react';
import {
  applyInstantPrices,
  computeLinePriceVariance,
  getOriginalLinePrice,
  summarizeCartPriceVariance,
} from '../lib/priceOverride';
import type { PriceOverrideSummary } from '../lib/priceOverride';
import { formatWeightKg } from '../lib/cart';
import { formatAmount, roundAmount } from '../lib/format';
import type { CartItem } from '../lib/db/types';
import { Modal } from './Modal';

export function InstantPriceModal({
  items,
  focusLineId = null,
  username,
  onApply,
  onClose,
}: {
  items: CartItem[];
  focusLineId?: string | null;
  username: string;
  onApply: (nextItems: CartItem[], summary: PriceOverrideSummary, note: string) => void;
  onClose: () => void;
}) {
  const [draftPrices, setDraftPrices] = useState<Record<string, string>>(() =>
    Object.fromEntries(items.map((item) => [item.id, String(Number(item.price) || 0)])),
  );
  const [note, setNote] = useState(
    () => items.find((item) => item.priceOverrideNote)?.priceOverrideNote || '',
  );

  const numericUpdates: Record<string, number> = {};
  for (const item of items) {
    const parsed = parseFloat(draftPrices[item.id] ?? '');
    numericUpdates[item.id] = Number.isFinite(parsed) && parsed >= 0 ? roundAmount(parsed) : 0;
  }

  const previewItems = applyInstantPrices(items, numericUpdates, username, note);
  const previewSummary = summarizeCartPriceVariance(previewItems);

  function handleResetOne(item: CartItem) {
    setDraftPrices((prev) => ({ ...prev, [item.id]: String(getOriginalLinePrice(item)) }));
  }

  function handleResetAll() {
    setDraftPrices(
      Object.fromEntries(items.map((item) => [item.id, String(getOriginalLinePrice(item))])),
    );
    setNote('');
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    onApply(previewItems, previewSummary, note.trim());
  }

  return (
    <Modal
      title="Instant Price Change (Owner)"
      onClose={onClose}
      wide
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleResetAll}
            disabled={previewSummary.adjustedLineCount === 0}
            className="inline-flex items-center gap-1 px-3 h-10 rounded-[8px] border border-[#788991] bg-white hover:bg-[#eff6ff] text-xs font-semibold text-[#273238] disabled:opacity-45 transition"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden /> Reset All
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 h-10 rounded-[8px] border border-[#788991] bg-white hover:bg-[#eff6ff] text-sm font-medium text-[#273238] transition"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="instantPriceForm"
              className="px-5 h-10 rounded-[8px] bg-[#2941e0] hover:bg-[#1f35c4] text-white text-sm font-semibold transition"
            >
              Apply Prices
            </button>
          </div>
        </div>
      }
    >
      <form id="instantPriceForm" onSubmit={handleSubmit} className="space-y-4">
        <div className="rounded-xl bg-[#eff6ff] border border-[#e0edff] px-3 py-2 text-xs text-[#273238] font-medium">
          Current order only — menu and website prices stay unchanged. Below original ={' '}
          <strong className="text-red-700">Loss</strong>, above original ={' '}
          <strong className="text-emerald-800">Profit</strong>.
        </div>

        <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1 custom-scrollbar">
          {previewItems.map((previewLine, index) => {
            const origItem = items[index];
            const originalUnit = getOriginalLinePrice(origItem);
            const variance = computeLinePriceVariance(previewLine, false);
            const isWeighted = Boolean(origItem.weightKg && origItem.weightKg > 0);
            const isChanged = Math.abs(variance.unitDiff) > 0.001;

            return (
              <div
                key={origItem.id}
                className={`rounded-2xl border p-3 space-y-2 transition-colors ${
                  variance.loss > 0
                    ? 'bg-red-50/50 border-red-200'
                    : variance.profit > 0
                      ? 'bg-emerald-50/50 border-emerald-200'
                      : 'bg-white border-[#e0edff]'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-medium text-sm text-[#000000]">
                      {origItem.name}{' '}
                      <span className="text-xs font-semibold text-[#526066] tabular-nums">
                        {isWeighted ? `(${formatWeightKg(origItem.weightKg!)})` : `× ${origItem.qty}`}
                      </span>
                    </p>
                    <p className="text-xs text-[#526066] tabular-nums">
                      Original {isWeighted ? 'line' : 'unit'}: {formatAmount(originalUnit)}
                    </p>
                  </div>

                  {variance.profit > 0 ? (
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[88px] text-xs font-bold bg-emerald-50 border border-emerald-200 text-emerald-800 tabular-nums shrink-0">
                      <TrendingUp className="w-3.5 h-3.5" aria-hidden /> +{formatAmount(variance.profit)} Profit
                    </span>
                  ) : variance.loss > 0 ? (
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[88px] text-xs font-bold bg-red-50 border border-red-200 text-red-700 tabular-nums shrink-0">
                      <TrendingDown className="w-3.5 h-3.5" aria-hidden /> -{formatAmount(variance.loss)} Loss
                    </span>
                  ) : (
                    <span className="inline-flex items-center px-2.5 py-1 rounded-[88px] text-xs font-medium bg-[#eff6ff] text-[#526066] shrink-0">
                      Original
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-end justify-between gap-2">
                  <label className="flex-1 min-w-40">
                    <span className="block text-[11px] font-medium text-[#526066] mb-1">
                      {isWeighted ? 'New line price (Rs)' : 'New unit price (Rs)'}
                    </span>
                    <input
                      type="number"
                      min={0}
                      step="any"
                      autoFocus={origItem.id === focusLineId}
                      aria-label={`New price for ${origItem.name}`}
                      value={draftPrices[origItem.id] ?? ''}
                      onChange={(e) =>
                        setDraftPrices((prev) => ({ ...prev, [origItem.id]: e.target.value }))
                      }
                      className="w-full px-3 h-9 text-sm font-semibold text-right border border-[#788991] rounded-[8px] bg-white text-[#000000] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#2941e0]"
                    />
                  </label>

                  <div className="flex items-center gap-2">
                    {!isWeighted && origItem.qty > 1 && (
                      <span className="text-xs text-[#526066] tabular-nums">
                        Line: <strong className="text-[#000000]">{formatAmount(numericUpdates[origItem.id] * origItem.qty)}</strong>
                      </span>
                    )}
                    {isChanged && (
                      <button
                        type="button"
                        onClick={() => handleResetOne(origItem)}
                        aria-label={`Reset price for ${origItem.name}`}
                        className="inline-flex items-center gap-1 px-2.5 h-9 rounded-[8px] border border-[#d4d4d8] bg-white hover:bg-[#eff6ff] text-xs font-semibold text-[#273238] transition"
                      >
                        <RotateCcw className="w-3.5 h-3.5" aria-hidden /> Reset
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <label className="block">
          <span className="block text-xs font-medium text-[#273238] mb-1">
            Reason / Note (optional — logged in Activity Log, hidden from customer bill)
          </span>
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="e.g. Regular VIP discount, custom portion, special request"
            className="w-full px-3 h-9 text-xs border border-[#788991] rounded-[8px] bg-white text-[#000000] focus:outline-none focus:ring-2 focus:ring-[#2941e0]"
          />
        </label>

        <div className="grid grid-cols-3 gap-2 rounded-2xl border border-[#e0edff] bg-[#f8fafd] p-3 text-xs tabular-nums">
          <div>
            <p className="text-[#526066]">Price Profit</p>
            <p className="font-display font-bold text-sm text-emerald-800">+{formatAmount(previewSummary.profit)}</p>
          </div>
          <div>
            <p className="text-[#526066]">Price Loss</p>
            <p className="font-display font-bold text-sm text-red-700">-{formatAmount(previewSummary.loss)}</p>
          </div>
          <div>
            <p className="text-[#526066]">Net Impact</p>
            <p
              className={`font-display font-bold text-sm ${
                previewSummary.net > 0
                  ? 'text-emerald-800'
                  : previewSummary.net < 0
                    ? 'text-red-700'
                    : 'text-[#000000]'
              }`}
            >
              {previewSummary.net > 0 ? `+${formatAmount(previewSummary.net)}` : formatAmount(previewSummary.net)}
            </p>
          </div>
        </div>
      </form>
    </Modal>
  );
}
