import { useState } from 'react';
import { AlertTriangle, Boxes } from 'lucide-react';
import type { InventoryItem } from '../lib/db/types';
import {
  formatCompactStockQty,
  getEffectiveLowStockThreshold,
  hasCustomLowStockThreshold,
  roundStockQty,
} from '../lib/inventory';

export interface LowStockBannerProps {
  items: InventoryItem[];
  threshold: number;
  onOpenInventory: () => void;
}

/**
 * Persistent red alert banner displayed on the POS workspace whenever raw inventory items
 * drop below their effective low-stock threshold (custom or global default), listing exact item names and remaining stock.
 */
export function LowStockBanner({ items, threshold, onOpenInventory }: LowStockBannerProps) {
  const [showAll, setShowAll] = useState(false);
  if (items.length === 0) return null;

  const outCount = items.filter((i) => roundStockQty(Number(i.stock) || 0) <= 0).length;
  const hasCustom = items.some(hasCustomLowStockThreshold);
  const visible = showAll ? items : items.slice(0, 6);
  const hiddenCount = items.length - visible.length;

  return (
    <div
      role="alert"
      aria-live="polite"
      className="rounded-2xl bg-red-50 border border-red-300 px-4 py-3 text-red-950 shadow-sm space-y-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="relative flex h-2.5 w-2.5 shrink-0" aria-hidden>
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-500 opacity-75" />
            <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-red-600" />
          </span>
          <AlertTriangle className="w-4 h-4 text-red-700 shrink-0" aria-hidden />
          <p className="text-xs sm:text-sm font-semibold text-red-900">
            {items.length} {items.length === 1 ? 'stock' : 'stocks'} low
            {hasCustom ? '' : ` (below ${formatCompactStockQty(threshold)})`}
          </p>
          {outCount > 0 && (
            <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-red-600 text-white text-[11px] font-bold tabular-nums">
              {outCount} out of stock
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={onOpenInventory}
          className="bg-red-600 hover:bg-red-700 text-white px-3.5 min-h-9 rounded-[8px] text-xs font-semibold inline-flex items-center gap-1.5 transition shrink-0"
        >
          <Boxes className="w-3.5 h-3.5" aria-hidden />
          Open Inventory
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {visible.map((item) => {
          const stock = roundStockQty(Number(item.stock) || 0);
          const unit = (item.unit || 'units').trim();
          const isOut = stock <= 0;
          const customLimit = hasCustomLowStockThreshold(item)
            ? getEffectiveLowStockThreshold(item, threshold)
            : null;
          return (
            <span
              key={item.id}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold tabular-nums ${
                isOut
                  ? 'bg-red-600 text-white'
                  : 'bg-white text-red-800 border border-red-300'
              }`}
            >
              <span>{item.name}</span>
              <span className={isOut ? 'text-red-100' : 'text-red-700'}>
                {isOut
                  ? `0 ${unit} (Out)`
                  : `${formatCompactStockQty(stock)} ${unit}${
                      customLimit !== null ? ` (< ${formatCompactStockQty(customLimit)})` : ''
                    }`}
              </span>
            </span>
          );
        })}
        {hiddenCount > 0 && (
          <button
            type="button"
            onClick={() => setShowAll(true)}
            className="px-2.5 py-1 rounded-full text-xs font-semibold bg-red-100 hover:bg-red-200 text-red-900 border border-red-300 transition"
          >
            +{hiddenCount} more
          </button>
        )}
        {showAll && items.length > 6 && (
          <button
            type="button"
            onClick={() => setShowAll(false)}
            className="px-2.5 py-1 rounded-full text-xs font-semibold bg-white hover:bg-red-100 text-red-800 border border-red-300 transition"
          >
            Show less
          </button>
        )}
      </div>
    </div>
  );
}
