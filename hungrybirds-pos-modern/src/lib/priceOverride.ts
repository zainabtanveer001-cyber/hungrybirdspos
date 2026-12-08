import { roundAmount } from './format';
import type { CartItem, Sale, UserRole } from './db/types';

export interface LinePriceVariance {
  originalUnit: number;
  currentUnit: number;
  unitDiff: number;
  effectiveQty: number;
  totalDiff: number;
  profit: number;
  loss: number;
}

export interface PriceOverrideSummary {
  /** Total extra revenue above original catalog prices (always >= 0). */
  profit: number;
  /** Total reduction below original catalog prices (always >= 0). */
  loss: number;
  /** Net variance (`profit - loss`): positive for net gain, negative for net loss. */
  net: number;
  adjustedLineCount: number;
  adjustedOrderCount: number;
}

/** Strict RBAC gate: only OWNER may view or trigger Instant Price changes. */
export function canInstantPrice(role?: UserRole): boolean {
  return role === 'OWNER';
}

/** Returns the baseline catalog price per unit (or per weighted line) prior to any instant-price override. */
export function getOriginalLinePrice(item: CartItem): number {
  return item.originalPrice !== undefined ? Number(item.originalPrice) || 0 : Number(item.price) || 0;
}

/** True when a line currently sells above or below its baseline catalog price via Instant Price. */
export function hasPriceOverride(item: CartItem): boolean {
  if (item.originalPrice === undefined) return false;
  return Math.abs((Number(item.price) || 0) - Number(item.originalPrice)) > 0.001;
}

/** Computes positive (`profit`) or negative (`loss`) variance for one cart or sale line. */
export function computeLinePriceVariance(item: CartItem, excludeRefunded = false): LinePriceVariance {
  const originalUnit = getOriginalLinePrice(item);
  const currentUnit = Number(item.price) || 0;
  const effectiveQty = excludeRefunded
    ? Math.max(0, (Number(item.qty) || 0) - (Number(item.refundedQty) || 0))
    : Math.max(0, Number(item.qty) || 0);

  if (!hasPriceOverride(item) || effectiveQty <= 0) {
    return {
      originalUnit,
      currentUnit,
      unitDiff: 0,
      effectiveQty,
      totalDiff: 0,
      profit: 0,
      loss: 0,
    };
  }

  const unitDiff = roundAmount(currentUnit - originalUnit);
  const totalDiff = roundAmount(unitDiff * effectiveQty);
  return {
    originalUnit,
    currentUnit,
    unitDiff,
    effectiveQty,
    totalDiff,
    profit: totalDiff > 0 ? totalDiff : 0,
    loss: totalDiff < 0 ? Math.abs(totalDiff) : 0,
  };
}

/** Clears an instant-price override and restores the exact original price and weight rate. */
export function resetLinePrice(item: CartItem): CartItem {
  const next: CartItem = {
    ...item,
    price: getOriginalLinePrice(item),
  };
  if (item.originalUnitRate !== undefined) {
    next.unitRate = item.originalUnitRate;
  }
  delete next.originalPrice;
  delete next.originalUnitRate;
  delete next.priceOverrideNote;
  delete next.priceOverrideBy;
  return next;
}

/** Applies a new instant unit price (or weighted line total) and stores original baseline metadata. */
export function applyLinePriceOverride(
  item: CartItem,
  nextPrice: number,
  username: string,
  note?: string,
): CartItem {
  const clean = roundAmount(Math.max(0, Number(nextPrice) || 0));
  const baseOriginal = getOriginalLinePrice(item);

  if (Math.abs(clean - baseOriginal) <= 0.001) {
    return resetLinePrice(item);
  }

  const next: CartItem = {
    ...item,
    price: clean,
    originalPrice: baseOriginal,
    priceOverrideBy: username,
  };

  if (item.weightKg && item.weightKg > 0) {
    if (item.originalUnitRate === undefined && item.unitRate !== undefined) {
      next.originalUnitRate = item.unitRate;
    }
    next.unitRate = roundAmount(clean / item.weightKg);
  }

  const trimmedNote = (note || '').trim();
  if (trimmedNote) {
    next.priceOverrideNote = trimmedNote;
  } else {
    delete next.priceOverrideNote;
  }

  return next;
}

/** Batch-applies numeric price overrides keyed by `CartItem.id`. */
export function applyInstantPrices(
  items: CartItem[],
  updates: Record<string, number>,
  username: string,
  note?: string,
): CartItem[] {
  return items.map((item) => {
    if (!Object.prototype.hasOwnProperty.call(updates, item.id)) return item;
    return applyLinePriceOverride(item, updates[item.id], username, note);
  });
}

/** Summarizes total instant-price profit (+above menu) and loss (-below menu) for a draft cart. */
export function summarizeCartPriceVariance(items: CartItem[]): PriceOverrideSummary {
  let profit = 0;
  let loss = 0;
  let adjustedLineCount = 0;

  for (const item of items) {
    const variance = computeLinePriceVariance(item, false);
    if (variance.profit > 0 || variance.loss > 0) {
      adjustedLineCount++;
      profit = roundAmount(profit + variance.profit);
      loss = roundAmount(loss + variance.loss);
    }
  }

  return {
    profit,
    loss,
    net: roundAmount(profit - loss),
    adjustedLineCount,
    adjustedOrderCount: adjustedLineCount > 0 ? 1 : 0,
  };
}

/**
 * Aggregates instant-price Profit & Loss attribution across completed sales
 * while excluding refunded quantities so voids/refunds never leave phantom variance.
 */
export function summarizeSalesPriceOverrides(sales: Sale[]): PriceOverrideSummary {
  let profit = 0;
  let loss = 0;
  let adjustedLineCount = 0;
  let adjustedOrderCount = 0;

  for (const sale of sales) {
    let saleHasAdjustment = false;
    for (const item of sale.items || []) {
      const variance = computeLinePriceVariance(item, true);
      if (variance.profit > 0 || variance.loss > 0) {
        saleHasAdjustment = true;
        adjustedLineCount++;
        profit = roundAmount(profit + variance.profit);
        loss = roundAmount(loss + variance.loss);
      }
    }
    if (saleHasAdjustment) adjustedOrderCount++;
  }

  return {
    profit,
    loss,
    net: roundAmount(profit - loss),
    adjustedLineCount,
    adjustedOrderCount,
  };
}
