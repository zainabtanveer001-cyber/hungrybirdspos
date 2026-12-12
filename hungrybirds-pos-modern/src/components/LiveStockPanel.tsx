import { useState } from 'react';
import { AlertTriangle, Boxes, Lock, Plus, Minus } from 'lucide-react';
import { db } from '../lib/db';
import { useLive } from '../lib/useLive';
import {
  adjustStock,
  convertAdjustmentQty,
  formatLowStockItemSummary,
  formatStockQty,
  getLowStockItems,
  getLowStockThreshold,
  getSubUnitLabel,
  hasCustomLowStockThreshold,
  isLowStockItem,
} from '../lib/inventory';
import { buildShiftReport } from '../lib/shift';
import { formatAmount, normalizeCharge } from '../lib/format';
import { OwnerPinModal } from './OwnerPinModal';
import type { InventoryItem } from '../lib/db/types';

/**
 * Mirrors the old "Live Stock" card: hidden behind the owner PIN until unlocked.
 * ponytail: unlock lives in component state, so a page reload re-locks — that is
 * safer than persisting it, and matches "authenticate to view".
 */
export function LiveStockPanel({ canManage, username, onManage }: {
  canManage: boolean;
  username: string;
  onManage: () => void;
}) {
  const [unlocked, setUnlocked] = useState(false);
  const [prompting, setPrompting] = useState(false);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [useSubUnit, setUseSubUnit] = useState<Record<string, boolean>>({});
  const items = useLive(() => db.inventory.toArray(), []);
  const threshold = useLive(() => getLowStockThreshold(), []) ?? 5;
  const shift = useLive(() => buildShiftReport(), []);

  const lowStock = getLowStockItems(items ?? [], threshold);

  async function adjustBy(item: InventoryItem, sign: 1 | -1) {
    const subUnit = getSubUnitLabel(item.unit);
    const useSub = Boolean(subUnit && useSubUnit[item.id]);
    const raw = parseFloat(amounts[item.id] ?? '1');
    const magnitude = convertAdjustmentQty(raw, useSub ? 'sub' : 'base');
    if (magnitude <= 0) return;
    await adjustStock(item, sign * magnitude, username);
  }

  return (
    <>
      <section className="bg-white p-4 rounded-2xl border border-[#e0edff]">
        <div className="flex justify-between items-center mb-3">
          <h3 className="font-display text-sm font-medium text-[#273238] flex items-center gap-2">
            <Boxes className={`w-4 h-4 ${canManage && lowStock.length > 0 ? 'text-red-600' : 'text-[#2941e0]'}`} aria-hidden />
            <span>Live Stock</span>
            {canManage && lowStock.length > 0 && (
              <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-red-600 text-white text-[11px] font-bold tabular-nums">
                {lowStock.length} low
              </span>
            )}
          </h3>
          <div className="flex items-center gap-1.5">
            {unlocked && (
              <button
                type="button"
                onClick={() => setUnlocked(false)}
                className="text-xs bg-red-50 text-red-700 px-3 min-h-9 rounded-[8px] font-semibold border border-red-200 hover:bg-red-100 transition"
              >
                Lock
              </button>
            )}
            {canManage && (
              <button
                type="button"
                onClick={onManage}
                className="text-xs text-[#2941e0] bg-[#eff6ff] hover:bg-[#e0edff] px-3 min-h-9 rounded-[8px] font-semibold transition"
              >
                Manage
              </button>
            )}
          </div>
        </div>

        {!unlocked ? (
          <div className="text-center py-6 border border-[#e0edff] rounded-2xl bg-[#eff6ff]/40 space-y-2.5">
            <Lock className="w-6 h-6 mx-auto text-[#526066]" aria-hidden />
            <p className="text-xs font-medium text-[#526066]">Stock Protected</p>
            <button
              type="button"
              onClick={() => setPrompting(true)}
              className="bg-[#2941e0] text-white px-4 h-10 rounded-[8px] text-xs font-semibold hover:bg-[#1f35c4] transition"
            >
              Authenticate to View
            </button>
          </div>
        ) : (
          <div className="space-y-2.5 text-xs">
            <div className="grid grid-cols-3 gap-1.5 p-2.5 rounded-xl bg-[#eff6ff]/70 border border-[#e0edff] text-center">
              <div>
                <span className="block text-[11px] font-medium text-[#526066]">Shift Sales</span>
                <strong className="font-bold text-xs text-[#000000] tabular-nums">
                  {formatAmount(shift?.totalSales ?? 0)}
                </strong>
              </div>
              <div>
                <span className="block text-[11px] font-medium text-[#526066]">Live Cost</span>
                <strong className="font-bold text-xs text-red-700 tabular-nums">
                  {formatAmount(shift?.consumedCost ?? 0)}
                </strong>
              </div>
              <div>
                <span className="block text-[11px] font-medium text-[#526066]">Live P&amp;L</span>
                <strong
                  className={`font-bold text-xs tabular-nums ${
                    (shift?.netProfit ?? 0) >= 0 ? 'text-emerald-800' : 'text-red-700'
                  }`}
                >
                  {formatAmount(shift?.netProfit ?? 0)}
                </strong>
              </div>
            </div>

            <div className="space-y-1.5 max-h-60 overflow-y-auto custom-scrollbar pr-1">
              {!items?.length ? (
                <p className="text-[#616f75] text-center py-3">No raw inventory found.</p>
              ) : (
                items.map((item) => {
                  const subUnit = getSubUnitLabel(item.unit);
                  const subActive = Boolean(subUnit && useSubUnit[item.id]);
                  const activeUnitLabel = subActive ? subUnit! : (item.unit || 'unit');
                  const rawAmount = amounts[item.id] ?? '1';
                  return (
                  <div key={item.id} className="p-2.5 bg-[#f8fafd] rounded-[10px] border border-[#e0edff]">
                    <div className="flex justify-between items-center gap-2">
                      <div className="min-w-0">
                        <p className="font-semibold text-[#000000] truncate">{item.name}</p>
                        <p className="text-xs text-[#526066] tabular-nums">
                          Cost/unit: Rs {normalizeCharge(item.cost || 0).toFixed(2)} · Unit: {item.unit}
                        </p>
                      </div>
                      <span className={`font-bold text-xs shrink-0 tabular-nums ${isLowStockItem(item, threshold) ? 'text-red-700' : 'text-emerald-800'}`}>
                        {formatStockQty(Number(item.stock) || 0)} {item.unit}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 mt-2">
                      <input
                        type="number"
                        min={0}
                        step="any"
                        value={rawAmount}
                        onChange={(e) => setAmounts((prev) => ({ ...prev, [item.id]: e.target.value }))}
                        aria-label={`Adjustment amount for ${item.name} in ${activeUnitLabel}`}
                        className="w-20 h-9 px-2 text-xs font-semibold rounded-[8px] border border-[#788991] bg-white text-[#000000] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#2941e0]"
                      />
                      {subUnit ? (
                        <div role="group" aria-label={`Adjustment unit for ${item.name}`} className="inline-flex rounded-[8px] border border-[#788991] overflow-hidden bg-white h-9 shrink-0">
                          <button
                            type="button"
                            onClick={() => setUseSubUnit((prev) => ({ ...prev, [item.id]: false }))}
                            aria-pressed={!subActive}
                            className={`px-2 text-[11px] font-semibold transition ${!subActive ? 'bg-[#2941e0] text-white' : 'text-[#273238] hover:bg-[#eff6ff]'}`}
                          >
                            {item.unit}
                          </button>
                          <button
                            type="button"
                            onClick={() => setUseSubUnit((prev) => ({ ...prev, [item.id]: true }))}
                            aria-pressed={subActive}
                            className={`px-2 text-[11px] font-semibold transition ${subActive ? 'bg-[#2941e0] text-white' : 'text-[#273238] hover:bg-[#eff6ff]'}`}
                          >
                            {subUnit}
                          </button>
                        </div>
                      ) : (
                        <span className="text-[11px] font-medium text-[#526066] px-1">{activeUnitLabel}</span>
                      )}
                      <button
                        type="button"
                        onClick={() => void adjustBy(item, 1)}
                        aria-label={`Add ${rawAmount || 0} ${activeUnitLabel} of ${item.name}`}
                        className="bg-emerald-50 border border-emerald-300 text-emerald-800 text-xs font-semibold px-2.5 h-9 rounded-[8px] hover:bg-emerald-100 flex items-center gap-1 transition"
                      >
                        <Plus className="w-3.5 h-3.5" aria-hidden /> Add
                      </button>
                      <button
                        type="button"
                        onClick={() => void adjustBy(item, -1)}
                        aria-label={`Deduct ${rawAmount || 0} ${activeUnitLabel} of ${item.name}`}
                        className="bg-red-50 border border-red-300 text-red-700 text-xs font-semibold px-2.5 h-9 rounded-[8px] hover:bg-red-100 flex items-center gap-1 transition"
                      >
                        <Minus className="w-3.5 h-3.5" aria-hidden /> Use
                      </button>
                    </div>
                  </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {unlocked && lowStock.length > 0 && (
          <p className="mt-2.5 text-xs font-semibold text-red-900 bg-red-50 border border-red-300 rounded-[10px] px-2.5 py-2 flex items-start gap-1.5">
            <AlertTriangle className="w-4 h-4 mt-0.5 text-red-700 shrink-0" aria-hidden />
            <span>
              {lowStock.length} item{lowStock.length === 1 ? '' : 's'} low on stock
              {lowStock.some(hasCustomLowStockThreshold) ? '' : ` (below ${threshold})`}:{' '}
              {lowStock.slice(0, 4).map(formatLowStockItemSummary).join(', ')}
              {lowStock.length > 4 ? ` +${lowStock.length - 4} more` : ''}
            </span>
          </p>
        )}
      </section>

      {prompting && (
        <OwnerPinModal
          action="Enter the owner PIN to view live stock levels."
          onClose={() => setPrompting(false)}
          onAuthorized={() => {
            setPrompting(false);
            setUnlocked(true);
          }}
        />
      )}
    </>
  );
}
