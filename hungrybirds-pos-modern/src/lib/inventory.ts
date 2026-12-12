import { db } from './db';
import { logAudit } from './audit';
import { pushInventory } from './sync';
import type { InventoryItem } from './db/types';

const THRESHOLD_KEY = 'lowStockThreshold';
export const DEFAULT_LOW_STOCK_THRESHOLD = 5;
const DEFAULT_THRESHOLD = DEFAULT_LOW_STOCK_THRESHOLD;
export const SHIFT_STOCK_DELTAS_KEY = 'shiftStockDeltas';

export function roundStockQty(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 10000) / 10000;
}

/** Formats stock/usage quantities to 2 decimals, or 3 decimals when sub-unit (1 g / 1 ml) precision is present. */
export function formatStockQty(value: number): string {
  const rounded = roundStockQty(value);
  const thousandths = Math.round(Math.abs(rounded) * 1000) % 10;
  return thousandths !== 0 ? rounded.toFixed(3) : rounded.toFixed(2);
}

/** Returns `'g'` for kg-based units or `'ml'` for liter-based units so staff can enter small amounts without decimals. */
export function getSubUnitLabel(unit: string): 'g' | 'ml' | null {
  const clean = String(unit || '').trim();
  if (/^(kg|kgs|kilogram|kilograms)$/i.test(clean)) return 'g';
  if (/^(l|lt|ltr|liter|liters|litre|litres)$/i.test(clean)) return 'ml';
  return null;
}

/** Converts an entered stock adjustment to the ingredient's stored base unit (`g -> kg` or `ml -> L`). */
export function convertAdjustmentQty(amount: number, inputUnit: 'base' | 'sub'): number {
  const clean = Number(amount);
  if (!Number.isFinite(clean) || clean <= 0) return 0;
  return roundStockQty(inputUnit === 'sub' ? clean / 1000 : clean);
}

/**
 * Pure helper: updates the active shift's net manual stock reduction map when an
 * ingredient's stock changes by `stockChange` (`newStock - oldStock`) outside of a sale.
 * - Negative `stockChange` (manual deduction / wastage) increases consumed quantity.
 * - Positive `stockChange` (manual addition) offsets any prior manual deduction in the
 *   same shift down to 0, without ever making consumed quantity negative.
 */
export function applyStockDelta(
  current: Record<string, number>,
  inventoryId: string,
  stockChange: number,
): Record<string, number> {
  const delta = Number(stockChange) || 0;
  if (!inventoryId || delta === 0) return { ...current };
  const prev = Number(current[inventoryId]) || 0;
  const nextQty = Math.max(0, Math.round((prev - delta) * 10000) / 10000);
  const next = { ...current };
  if (nextQty > 0) next[inventoryId] = nextQty;
  else delete next[inventoryId];
  return next;
}

export async function getShiftStockDeltas(): Promise<Record<string, number>> {
  const stored = await db.settings.get(SHIFT_STOCK_DELTAS_KEY);
  if (!stored?.value) return {};
  try {
    const parsed = typeof stored.value === 'string' ? JSON.parse(stored.value) : stored.value;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, number>) : {};
  } catch {
    return {};
  }
}

export async function recordShiftStockDelta(inventoryId: string, stockChange: number): Promise<void> {
  if (!inventoryId || !Number.isFinite(stockChange) || stockChange === 0) return;
  const current = await getShiftStockDeltas();
  const updated = applyStockDelta(current, inventoryId, stockChange);
  await db.settings.put({ key: SHIFT_STOCK_DELTAS_KEY, value: JSON.stringify(updated) });
}

export async function clearShiftStockDeltas(): Promise<void> {
  await db.settings.delete(SHIFT_STOCK_DELTAS_KEY);
}

/** Clears an accidental or stale manual shift consumption delta for one ingredient without altering shelf stock. */
export async function clearIngredientShiftDelta(inventoryId: string): Promise<void> {
  if (!inventoryId) return;
  const current = await getShiftStockDeltas();
  if (!(inventoryId in current)) return;
  const updated = { ...current };
  delete updated[inventoryId];
  if (Object.keys(updated).length === 0) {
    await db.settings.delete(SHIFT_STOCK_DELTAS_KEY);
  } else {
    await db.settings.put({ key: SHIFT_STOCK_DELTAS_KEY, value: JSON.stringify(updated) });
  }
}

export async function getLowStockThreshold(): Promise<number> {
  const stored = await db.settings.get(THRESHOLD_KEY);
  const value = stored ? Number(stored.value) : DEFAULT_THRESHOLD;
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_THRESHOLD;
}

export async function setLowStockThreshold(value: number): Promise<void> {
  await db.settings.put({ key: THRESHOLD_KEY, value: String(value) });
}

export type StockAlertLevel = 'out' | 'low' | 'ok';

function resolveThresholdLimit(threshold: number): number {
  return Number.isFinite(threshold) && threshold >= 0 ? threshold : DEFAULT_LOW_STOCK_THRESHOLD;
}

/** True when stock is strictly below `threshold` (or `<= 0` when threshold is configured as `0`). */
export function isLowStockItem(
  item: Pick<InventoryItem, 'stock'>,
  threshold = DEFAULT_LOW_STOCK_THRESHOLD,
): boolean {
  const stock = roundStockQty(Number(item.stock) || 0);
  const limit = resolveThresholdLimit(threshold);
  if (limit === 0) return stock <= 0;
  return stock < limit;
}

/** Classifies an inventory item as `'out'` (`<= 0`), `'low'` (`< threshold`), or `'ok'`. */
export function getStockAlertLevel(
  item: Pick<InventoryItem, 'stock'>,
  threshold = DEFAULT_LOW_STOCK_THRESHOLD,
): StockAlertLevel {
  const stock = roundStockQty(Number(item.stock) || 0);
  if (stock <= 0) return 'out';
  return isLowStockItem(item, threshold) ? 'low' : 'ok';
}

/** Returns all low-stock items sorted by urgency (0 stock first, then lowest remaining stock, then name). */
export function getLowStockItems(
  items: readonly InventoryItem[],
  threshold = DEFAULT_LOW_STOCK_THRESHOLD,
): InventoryItem[] {
  return items
    .filter((i) => isLowStockItem(i, threshold))
    .sort((a, b) => {
      const diff = roundStockQty(Number(a.stock) || 0) - roundStockQty(Number(b.stock) || 0);
      if (diff !== 0) return diff;
      return a.name.localeCompare(b.name);
    });
}

/** Sorts inventory items so Out-of-Stock items appear first, followed by Low-Stock items, then healthy items alphabetically. */
export function sortInventoryByUrgency(
  items: readonly InventoryItem[],
  threshold = DEFAULT_LOW_STOCK_THRESHOLD,
): InventoryItem[] {
  const rank: Record<StockAlertLevel, number> = { out: 0, low: 1, ok: 2 };
  return [...items].sort((a, b) => {
    const levelA = getStockAlertLevel(a, threshold);
    const levelB = getStockAlertLevel(b, threshold);
    if (rank[levelA] !== rank[levelB]) return rank[levelA] - rank[levelB];
    if (levelA !== 'ok') {
      const diff = roundStockQty(Number(a.stock) || 0) - roundStockQty(Number(b.stock) || 0);
      if (diff !== 0) return diff;
    }
    return a.name.localeCompare(b.name);
  });
}

function formatCompactStockNumber(value: number): string {
  const rounded = roundStockQty(Number(value) || 0);
  if (Number.isInteger(rounded)) return String(rounded);
  return formatStockQty(rounded).replace(/\.?0+$/, '');
}

/** Formats a single low-stock item with remaining quantity and unit for alerts/pills. */
export function formatLowStockItemSummary(
  item: Pick<InventoryItem, 'name' | 'stock' | 'unit'>,
): string {
  const stock = roundStockQty(Number(item.stock) || 0);
  const unit = (item.unit || 'units').trim();
  if (stock <= 0) return `${item.name} (0 ${unit} — Out)`;
  return `${item.name} (${formatCompactStockNumber(stock)} ${unit})`;
}

/** Returns items that just crossed below `threshold` or dropped from low stock to `0` since `previousStocks`. */
export function detectLowStockCrossings(
  previousStocks: ReadonlyMap<string, number>,
  currentItems: readonly InventoryItem[],
  threshold = DEFAULT_LOW_STOCK_THRESHOLD,
): InventoryItem[] {
  const crossed: InventoryItem[] = [];
  for (const item of currentItems) {
    if (!previousStocks.has(item.id)) continue;
    const prev = roundStockQty(Number(previousStocks.get(item.id)) || 0);
    const curr = roundStockQty(Number(item.stock) || 0);
    const wasLow = isLowStockItem({ stock: prev }, threshold);
    const isNowLow = isLowStockItem({ stock: curr }, threshold);
    const droppedToOut = prev > 0 && curr <= 0;
    if ((!wasLow && isNowLow) || droppedToOut) {
      crossed.push(item);
    }
  }
  return sortInventoryByUrgency(crossed, threshold);
}

/** Formats a human-readable warning toast when 1 or more ingredients drop below threshold. */
export function formatLowStockToastMessage(
  crossed: readonly InventoryItem[],
  threshold = DEFAULT_LOW_STOCK_THRESHOLD,
): string {
  if (!crossed.length) return '';
  if (crossed.length === 1) {
    const item = crossed[0];
    const stock = roundStockQty(Number(item.stock) || 0);
    const unit = (item.unit || 'units').trim();
    if (stock <= 0) {
      return `OUT OF STOCK: "${item.name}" is now 0 ${unit}!`;
    }
    return `Low stock warning: "${item.name}" dropped to ${formatCompactStockNumber(stock)} ${unit} (below ${threshold}).`;
  }
  const preview = crossed.slice(0, 3).map(formatLowStockItemSummary).join(', ');
  const more = crossed.length - 3;
  return `Low stock warning (${crossed.length} items below ${threshold}): ${preview}${more > 0 ? ` +${more} more` : ''}`;
}

export function newInventoryId(): string {
  return `INV_${Date.now()}`;
}

/** Clamps free-typed stock/cost, which come straight from number inputs. */
export function normalizeQuantity(value: string | number): number | null {
  const amount = parseFloat(String(value));
  return Number.isFinite(amount) && amount >= 0 ? amount : null;
}

export async function adjustStock(item: InventoryItem, delta: number, user: string): Promise<void> {
  const prevStock = roundStockQty(Number(item.stock) || 0);
  const updated = roundStockQty(Math.max(0, prevStock + delta));
  const actualChange = roundStockQty(updated - prevStock);
  if (actualChange === 0) return;
  await db.inventory.update(item.id, { stock: updated });
  pushInventory(item.id);
  const unitSuffix = item.unit ? ` ${item.unit}` : ' units';
  await logAudit(
    'STOCK_ADJUST',
    `${actualChange > 0 ? 'Added' : 'Removed'} ${Math.abs(actualChange)}${unitSuffix} of "${item.name}" (now ${updated})`,
    user,
  );
}
