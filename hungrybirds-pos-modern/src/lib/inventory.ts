import { db } from './db';
import { logAudit } from './audit';
import { pushInventory } from './sync';
import type { InventoryItem } from './db/types';

const THRESHOLD_KEY = 'lowStockThreshold';
const DEFAULT_THRESHOLD = 5;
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
  await recordShiftStockDelta(item.id, actualChange);
  pushInventory(item.id);
  const unitSuffix = item.unit ? ` ${item.unit}` : ' units';
  await logAudit(
    'STOCK_ADJUST',
    `${actualChange > 0 ? 'Added' : 'Removed'} ${Math.abs(actualChange)}${unitSuffix} of "${item.name}" (now ${updated})`,
    user,
  );
}
