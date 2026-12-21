import { db } from './db';
import { logAudit } from './audit';
import { computeCategoryBreakdown } from './categoryAnalytics';
import type { CategorySalesRow } from './categoryAnalytics';
import { buildShiftCustomers } from './customers';
import { collectLineIngredientRequirements } from './deals';
import { clearShiftStockDeltas, SHIFT_STOCK_DELTAS_KEY } from './inventory';
import { collectModifierIngredientUsage } from './modifiers';
import { isActiveSale } from './orderSearch';
import { summarizeSalesPriceOverrides } from './priceOverride';
import type { PriceOverrideSummary } from './priceOverride';
import { isApproved } from './suppliers';
import {
  isSyncEnabled,
  pushShiftCloseSync,
  pushShiftSettingsSync,
  syncShiftState,
} from './sync';
import { mergeClosedShiftReports, mergeDeletedClosedShiftIds, parseDeletedClosedShiftIds } from './syncMap';
import type { Category, Expense, InventoryItem, MenuItem, Recipe, Sale, UserRole } from './db/types';

const SHIFT_START = 'shiftStartTime';
const OPENING_CASH = 'shiftOpeningCash';
export const SHIFT_OPENED_BY_KEY = 'shiftOpenedBy';
export const CLOSED_SHIFT_REPORTS_KEY = 'closedShiftReports';
export const DELETED_CLOSED_SHIFT_IDS_KEY = 'deletedClosedShiftIds';

export const PKR_DENOMINATIONS = [5000, 1000, 500, 100, 50, 20, 10] as const;

export interface BlindCloseInput {
  countedCash: number;
  denominations?: Record<string, number>;
  looseCoins?: number;
  note?: string;
}

export interface ClosedShiftRecord {
  id: string;
  startedAt: string;
  closedAt: string;
  openedBy?: string;
  closedBy: string;
  role?: string;
  openingCash: number;
  expectedDrawerCash: number;
  countedCash: number;
  variance: number;
  netCash: number;
  cardCollected: number;
  onlineCollected: number;
  totalSales: number;
  orderCount: number;
  denominations?: Record<string, number>;
  looseCoins?: number;
  note?: string;
  dineIn?: number;
  takeaway?: number;
  delivery?: number;
  totalDiscounts?: number;
  discountedOrderCount?: number;
  discountsByStaff?: Array<{ user: string; amount: number }>;
  priceOverrides?: PriceOverrideSummary;
  categorySales?: CategorySalesRow[];
  consumedCost?: number;
  grossProfit?: number;
  shiftExpenses?: number;
  netProfit?: number;
  uniqueCustomerCount?: number;
  updatedAt?: string;
  editedBy?: string;
}

export interface UpdateClosedShiftInput {
  startedAt?: string;
  closedAt?: string;
  openedBy?: string;
  closedBy?: string;
  openingCash?: number;
  countedCash?: number;
  totalSales?: number;
  orderCount?: number;
  netCash?: number;
  cardCollected?: number;
  onlineCollected?: number;
  dineIn?: number;
  takeaway?: number;
  delivery?: number;
  totalDiscounts?: number;
  discountedOrderCount?: number;
  uniqueCustomerCount?: number;
  note?: string;
}

/**
 * Recomputes an archived shift's sales, payment tenders, order counts, drawer expected/variance,
 * and profit strictly from its linked active `Sale` records (using `getSalesForShift`).
 */
export function recalculateShiftTotalsFromSales(
  shift: ClosedShiftRecord,
  allSales: Sale[],
): {
  matchedOrders: number;
  totalSales: number;
  orderCount: number;
  netCash: number;
  cardCollected: number;
  onlineCollected: number;
  dineIn: number;
  takeaway: number;
  delivery: number;
  totalDiscounts: number;
  discountedOrderCount: number;
  uniqueCustomerCount: number;
  expectedDrawerCash: number;
  variance: number;
  grossProfit?: number;
  netProfit?: number;
} {
  const shiftSales = getSalesForShift(allSales, shift);
  const sum = (pick: (sale: Sale) => number) => shiftSales.reduce((total, sale) => total + pick(sale), 0);

  const totalSales = roundTwo(
    sum((s) => Math.max(0, (Number(s.total) || 0) - (Number(s.refundedAmount) || 0))),
  );
  const cashCollected = sum((sale) =>
    (sale.payments || []).reduce((total, payment) => {
      if ((payment.method || 'Cash') !== 'Cash') return total;
      return total + (Number(payment.cashGiven ?? payment.amount ?? 0) || 0);
    }, 0),
  );
  const changeGiven = sum((s) => Number(s.totalChange) || 0);
  const rawCardCollected = sum((sale) =>
    (sale.payments || []).reduce((total, payment) => {
      if (payment.method !== 'Card') return total;
      return total + (Number(payment.amount) || 0);
    }, 0),
  );
  const rawOnlineCollected = sum((sale) =>
    (sale.payments || []).reduce((total, payment) => {
      if (payment.method !== 'Online') return total;
      return total + (Number(payment.amount) || 0);
    }, 0),
  );

  let cashRefunded = 0;
  let cardRefunded = 0;
  let onlineRefunded = 0;
  let totalDiscounts = 0;
  let discountedOrderCount = 0;
  for (const sale of shiftSales) {
    const allocated = allocateSaleRefundsByMethod(sale);
    cashRefunded = roundTwo(cashRefunded + allocated.cashRefunded);
    cardRefunded = roundTwo(cardRefunded + allocated.cardRefunded);
    onlineRefunded = roundTwo(onlineRefunded + allocated.onlineRefunded);

    const disc =
      Number(sale.discountAmount) || ((Number(sale.subtotal) || 0) * (Number(sale.discountPercent) || 0)) / 100;
    totalDiscounts = roundTwo(totalDiscounts + disc);
    if (disc > 0) discountedOrderCount += 1;
  }

  const netCash = roundTwo(cashCollected - changeGiven - cashRefunded);
  const cardCollected = roundTwo(Math.max(0, rawCardCollected - cardRefunded));
  const onlineCollected = roundTwo(Math.max(0, rawOnlineCollected - onlineRefunded));
  const dineIn = roundTwo(
    sum((s) => (s.orderType === 'DINE_IN' ? Math.max(0, (Number(s.total) || 0) - (Number(s.refundedAmount) || 0)) : 0)),
  );
  const takeaway = roundTwo(
    sum((s) => (s.orderType === 'TAKEAWAY' ? Math.max(0, (Number(s.total) || 0) - (Number(s.refundedAmount) || 0)) : 0)),
  );
  const delivery = roundTwo(
    sum((s) => (s.orderType === 'DELIVERY' ? Math.max(0, (Number(s.total) || 0) - (Number(s.refundedAmount) || 0)) : 0)),
  );
  const uniqueCustomerCount = buildShiftCustomers(shiftSales).length;
  const expectedDrawerCash = roundTwo((Number(shift.openingCash) || 0) + netCash);
  const { variance } = computeDrawerVariance(expectedDrawerCash, Number(shift.countedCash) || 0);

  const hasCostTracking = shift.consumedCost !== undefined || shift.grossProfit !== undefined;
  const grossProfit = hasCostTracking ? roundTwo(totalSales - (Number(shift.consumedCost) || 0)) : undefined;
  const netProfit =
    hasCostTracking || shift.shiftExpenses !== undefined || shift.netProfit !== undefined
      ? roundTwo((grossProfit ?? totalSales - (Number(shift.consumedCost) || 0)) - (Number(shift.shiftExpenses) || 0))
      : undefined;

  return {
    matchedOrders: shiftSales.length,
    totalSales,
    orderCount: shiftSales.length,
    netCash,
    cardCollected,
    onlineCollected,
    dineIn,
    takeaway,
    delivery,
    totalDiscounts,
    discountedOrderCount,
    uniqueCustomerCount,
    expectedDrawerCash,
    variance,
    ...(grossProfit !== undefined ? { grossProfit } : {}),
    ...(netProfit !== undefined ? { netProfit } : {}),
  };
}

/** Only the Owner may edit or delete archived closed-shift entries. */
export function canManageClosedShifts(role?: UserRole | string): boolean {
  return role === 'OWNER';
}

export async function getDeletedClosedShiftIds(): Promise<string[]> {
  const stored = await db.settings.get(DELETED_CLOSED_SHIFT_IDS_KEY);
  return parseDeletedClosedShiftIds(stored?.value);
}

/**
 * Flags archived shifts that look like accidental duplicates created across devices/clocks.
 * Never deletes records automatically; Owners review and confirm any deletion.
 */
export function findDuplicateClosedShiftIds(reports: ClosedShiftRecord[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  const addPair = (aId: string, bId: string) => {
    const aList = map.get(aId) ?? [];
    if (!aList.includes(bId)) aList.push(bId);
    map.set(aId, aList);
    const bList = map.get(bId) ?? [];
    if (!bList.includes(aId)) bList.push(aId);
    map.set(bId, bList);
  };

  for (let i = 0; i < reports.length; i += 1) {
    const a = reports[i];
    const aStart = Date.parse(String(a.startedAt || ''));
    const aClose = Date.parse(String(a.closedAt || ''));
    for (let j = i + 1; j < reports.length; j += 1) {
      const b = reports[j];
      if (!a.id || !b.id || a.id === b.id) continue;
      const bStart = Date.parse(String(b.startedAt || ''));
      const bClose = Date.parse(String(b.closedAt || ''));
      const startDiff = Number.isFinite(aStart) && Number.isFinite(bStart) ? Math.abs(aStart - bStart) : Number.POSITIVE_INFINITY;
      const closeDiff = Number.isFinite(aClose) && Number.isFinite(bClose) ? Math.abs(aClose - bClose) : Number.POSITIVE_INFINITY;
      const sameOrders = Number(a.orderCount) === Number(b.orderCount);
      const sameSales = Math.abs((Number(a.totalSales) || 0) - (Number(b.totalSales) || 0)) <= 0.01;
      const sameCounted = Math.abs((Number(a.countedCash) || 0) - (Number(b.countedCash) || 0)) <= 0.01;
      const hasActivity = Number(a.orderCount) > 0 || (Number(a.totalSales) || 0) > 0;

      const sameWindow = startDiff <= 2 * 60_000 && closeDiff <= 10 * 60_000;
      const sameStartAndTotals = startDiff <= 60_000 && sameOrders && sameSales;
      const nearCloseSameActivity = hasActivity && closeDiff <= 5 * 60_000 && sameOrders && sameSales && sameCounted;

      if (sameWindow || sameStartAndTotals || nearCloseSameActivity) {
        addPair(a.id, b.id);
      }
    }
  }
  return map;
}

export interface CloseShiftResult extends ClosedShiftRecord {
  syncedToCloud?: boolean;
}

export interface CloseShiftOptions {
  expectedShiftStart?: string;
  skipSync?: boolean;
}

/** Raised when another device/account closed the current shift before this device confirmed close. */
export class ShiftAlreadyClosedError extends Error {
  latestShift?: ClosedShiftRecord;

  constructor(message: string, latestShift?: ClosedShiftRecord) {
    super(message);
    this.name = 'ShiftAlreadyClosedError';
    this.latestShift = latestShift;
  }
}

function roundTwo(value: number): number {
  const clean = Number(value);
  if (!Number.isFinite(clean)) return 0;
  return Math.round(clean * 100) / 100;
}

/**
 * Breaks a sale's refunded amount down by tender method so shift cash drawer and card/online
 * totals stay accurate even for split-tender bills or legacy refunds without a `method` field.
 */
export function allocateSaleRefundsByMethod(sale: Sale): {
  cashRefunded: number;
  cardRefunded: number;
  onlineRefunded: number;
} {
  let cashRefunded = 0;
  let cardRefunded = 0;
  let onlineRefunded = 0;

  for (const record of sale.refunds || []) {
    const amt = Math.max(0, Number(record.amount) || 0);
    if (amt <= 0) continue;
    if (record.method === 'Cash') cashRefunded = roundTwo(cashRefunded + amt);
    else if (record.method === 'Card') cardRefunded = roundTwo(cardRefunded + amt);
    else if (record.method === 'Online') onlineRefunded = roundTwo(onlineRefunded + amt);
  }

  const totalRefunded = Math.max(0, Number(sale.refundedAmount) || 0);
  const explicitTotal = roundTwo(cashRefunded + cardRefunded + onlineRefunded);
  const unattributed = roundTwo(Math.max(0, totalRefunded - explicitTotal));
  if (unattributed <= 0) {
    return { cashRefunded, cardRefunded, onlineRefunded };
  }

  let cashPaid = 0;
  let cardPaid = 0;
  let onlinePaid = 0;
  for (const payment of sale.payments || []) {
    const amt = Math.max(0, Number(payment.amount) || 0);
    if (payment.method === 'Card') cardPaid += amt;
    else if (payment.method === 'Online') onlinePaid += amt;
    else cashPaid += amt;
  }

  const paidSum = cashPaid + cardPaid + onlinePaid;
  if (paidSum <= 0) {
    return { cashRefunded: roundTwo(cashRefunded + unattributed), cardRefunded, onlineRefunded };
  }

  const cShare = roundTwo((unattributed * cashPaid) / paidSum);
  const cardShare = roundTwo((unattributed * cardPaid) / paidSum);
  const onlineShare = roundTwo((unattributed * onlinePaid) / paidSum);
  const remainder = roundTwo(unattributed - (cShare + cardShare + onlineShare));

  cashRefunded = roundTwo(cashRefunded + cShare);
  cardRefunded = roundTwo(cardRefunded + cardShare);
  onlineRefunded = roundTwo(onlineRefunded + onlineShare);
  if (remainder !== 0) {
    if (cardPaid >= cashPaid && cardPaid >= onlinePaid) cardRefunded = roundTwo(cardRefunded + remainder);
    else if (onlinePaid >= cashPaid && onlinePaid >= cardPaid) onlineRefunded = roundTwo(onlineRefunded + remainder);
    else cashRefunded = roundTwo(cashRefunded + remainder);
  }

  return { cashRefunded, cardRefunded, onlineRefunded };
}

/** Sums PKR note counts across denominations plus optional loose coins. */
export function computeDenominationTotal(
  counts: Record<string, number>,
  looseCoins = 0,
): number {
  let total = Math.max(0, roundTwo(looseCoins));
  for (const denom of PKR_DENOMINATIONS) {
    const qty = Math.max(0, Math.floor(Number(counts[String(denom)]) || 0));
    total = roundTwo(total + qty * denom);
  }
  return total;
}

/** Computes drawer cash variance (`counted - expected`) and status without FP drift. */
export function computeDrawerVariance(
  expectedDrawerCash: number,
  countedCash: number,
): { variance: number; status: 'EXACT' | 'OVER' | 'SHORT' } {
  const variance = roundTwo(roundTwo(countedCash) - roundTwo(expectedDrawerCash));
  if (variance > 0) return { variance, status: 'OVER' };
  if (variance < 0) return { variance, status: 'SHORT' };
  return { variance: 0, status: 'EXACT' };
}

export async function getClosedShiftReports(): Promise<ClosedShiftRecord[]> {
  const stored = await db.settings.get(CLOSED_SHIFT_REPORTS_KEY);
  if (!stored?.value) return [];
  try {
    const parsed = typeof stored.value === 'string' ? JSON.parse(stored.value) : stored.value;
    return Array.isArray(parsed) ? (parsed as ClosedShiftRecord[]) : [];
  } catch {
    return [];
  }
}

function startOfTodayIso(): string {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
}

function latestClosedShiftAt(reports: ClosedShiftRecord[]): string | undefined {
  let bestIso: string | undefined;
  let bestMs = Number.NaN;
  for (const report of reports) {
    const ms = Date.parse(String(report?.closedAt || ''));
    if (Number.isFinite(ms) && (!Number.isFinite(bestMs) || ms > bestMs)) {
      bestMs = ms;
      bestIso = String(report.closedAt);
    }
  }
  return bestIso;
}

async function safeToArray<T>(table: { toArray: () => PromiseLike<T[]> } | undefined): Promise<T[]> {
  try {
    if (!table || typeof table.toArray !== 'function') return [];
    return await table.toArray();
  } catch {
    return [];
  }
}

/** Initializes `shiftStartTime` on startup only when prior shift history anchors it; never fabricates midnight over cloud state. */
export async function ensureShiftStart(): Promise<string> {
  const stored = await db.settings.get(SHIFT_START);
  if (stored?.value) return String(stored.value);
  const closed = await getClosedShiftReports();
  const anchored = latestClosedShiftAt(closed);
  if (anchored) {
    await db.settings.put({ key: SHIFT_START, value: anchored });
    return anchored;
  }
  return startOfTodayIso();
}

/**
 * Strictly read-only: safe to call inside Dexie `liveQuery` callbacks (never writes
 * to IndexedDB, avoiding `ReadOnlyError` on fresh installs).
 */
export async function getShiftStart(): Promise<string> {
  const stored = await db.settings.get(SHIFT_START);
  if (stored?.value) return String(stored.value);
  const closed = await getClosedShiftReports();
  return latestClosedShiftAt(closed) ?? startOfTodayIso();
}

export async function getShiftOpenedBy(): Promise<string> {
  const stored = await db.settings.get(SHIFT_OPENED_BY_KEY);
  return typeof stored?.value === 'string' ? stored.value.trim() : '';
}

export async function getOpeningCash(): Promise<number> {
  const stored = await db.settings.get(OPENING_CASH);
  const value = stored ? Number(stored.value) : 0;
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export async function setOpeningCash(amount: number, openedBy?: string): Promise<number> {
  const wasSyncEnabled = isSyncEnabled();
  const value = Math.max(0, Number(amount) || 0);
  await db.settings.put({ key: OPENING_CASH, value: String(value) });
  const existingStart = await db.settings.get(SHIFT_START);
  if (!existingStart?.value) {
    await db.settings.put({ key: SHIFT_START, value: await getShiftStart() });
  }
  const cleanOpener = openedBy?.trim();
  if (cleanOpener) {
    await db.settings.put({ key: SHIFT_OPENED_BY_KEY, value: cleanOpener });
  }
  const keys = [SHIFT_START, OPENING_CASH];
  if (cleanOpener) keys.push(SHIFT_OPENED_BY_KEY);
  await pushShiftSettingsSync(keys, wasSyncEnabled).catch(() => false);
  return value;
}

export interface IngredientUsage {
  inventoryId: string;
  name: string;
  unit: string;
  recipeQty: number;
  manualQty: number;
  qtyConsumed: number;
  costPerUnit: number;
  costConsumed: number;
}

/**
 * Computes a single sale's ingredient cost at the current live inventory unit prices.
 * Excludes refunded quantities (`qty - refundedQty`) that were returned to stock.
 */
export function computeSaleLiveCost(
  sale: Sale,
  recipes: Recipe[],
  inventoryById: Map<string, InventoryItem>,
  menuById?: Map<string, MenuItem>,
): number {
  let cost = 0;
  const required = collectLineIngredientRequirements(sale.items || [], recipes, menuById, true);
  for (const [inventoryId, qty] of required) {
    const item = inventoryById.get(inventoryId);
    const unitCost = Number(item?.cost) || 0;
    cost += qty * unitCost;
  }
  for (const [inventoryId, modQty] of collectModifierIngredientUsage(sale.items || [], true)) {
    const item = inventoryById.get(inventoryId);
    const unitCost = Number(item?.cost) || 0;
    cost += modQty * unitCost;
  }
  return cost;
}

/**
 * Aggregates live ingredient usage and cost strictly from actual recipe and modifier
 * deductions across shift sales, priced at each ingredient's current unit cost.
 */
export function computeShiftUsage(
  shiftSales: Sale[],
  recipes: Recipe[],
  inventory: InventoryItem[],
  _ignoredManualDeltas: Record<string, number> = {},
  menuById?: Map<string, MenuItem>,
): { ingredients: IngredientUsage[]; consumedCost: number; manualCost: number } {
  const inventoryById = new Map(inventory.map((item) => [item.id, item]));
  const usage = new Map<string, IngredientUsage>();
  let consumedCost = 0;

  const ensureRow = (inventoryId: string): IngredientUsage => {
    const existing = usage.get(inventoryId);
    if (existing) return existing;
    const item = inventoryById.get(inventoryId);
    const row: IngredientUsage = {
      inventoryId,
      name: item?.name || inventoryId,
      unit: item?.unit || '',
      recipeQty: 0,
      manualQty: 0,
      qtyConsumed: 0,
      costPerUnit: Number(item?.cost) || 0,
      costConsumed: 0,
    };
    usage.set(inventoryId, row);
    return row;
  };

  for (const sale of shiftSales) {
    for (const [inventoryId, qty] of collectLineIngredientRequirements(sale.items || [], recipes, menuById, true)) {
      const row = ensureRow(inventoryId);
      row.recipeQty += qty;
      row.qtyConsumed += qty;
      const addedCost = qty * row.costPerUnit;
      row.costConsumed += addedCost;
      consumedCost += addedCost;
    }
    for (const [inventoryId, modQty] of collectModifierIngredientUsage(sale.items || [], true)) {
      const row = ensureRow(inventoryId);
      row.recipeQty += modQty;
      row.qtyConsumed += modQty;
      const addedCost = modQty * row.costPerUnit;
      row.costConsumed += addedCost;
      consumedCost += addedCost;
    }
  }

  return { ingredients: [...usage.values()], consumedCost, manualCost: 0 };
}

/** Returns all orders belonging to a specific archived shift (matching `sale.shiftId` or legacy time window). */
export function getSalesForShift(
  sales: Sale[],
  shift: Pick<ClosedShiftRecord, 'id' | 'startedAt' | 'closedAt'>,
): Sale[] {
  const startMs = new Date(shift.startedAt).getTime();
  const endMs = new Date(shift.closedAt).getTime();
  return sales
    .filter((sale) => {
      if (!isActiveSale(sale)) return false;
      if (sale.shiftId) return sale.shiftId === shift.id;
      const at = new Date(sale.timestamp).getTime();
      return Number.isFinite(at) && at >= startMs && at <= endMs;
    })
    .sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));
}

/** Returns all orders belonging to the currently open shift (newest-first, excluding prior closed shifts). */
export function getCurrentShiftSales(sales: Sale[], startedAt: string): Sale[] {
  const from = new Date(startedAt).getTime();
  return sales
    .filter((sale) => isActiveSale(sale) && !sale.shiftId && new Date(sale.timestamp).getTime() >= from)
    .sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));
}

/**
 * Ends the shift: syncs latest cloud state first to avoid double-closing across devices,
 * snapshots (locks) current ingredient costs onto the shift's sales, stamps `shiftId` so every
 * order remains permanently tied to this shift, union-merges permanent shift archives, resets
 * drawer opening cash, then flushes shift settings before individual sale updates.
 */
export async function closeShift(
  user: string,
  blindInput?: BlindCloseInput,
  role?: string,
  options?: CloseShiftOptions,
): Promise<CloseShiftResult> {
  const wasSyncEnabled = !options?.skipSync && isSyncEnabled();
  if (wasSyncEnabled) {
    await syncShiftState();
  }

  const [currentStart, existingReports] = await Promise.all([
    getShiftStart(),
    getClosedShiftReports(),
  ]);

  if (options?.expectedShiftStart) {
    const curMs = Date.parse(currentStart);
    const expMs = Date.parse(options.expectedShiftStart);
    if (
      currentStart !== options.expectedShiftStart &&
      Number.isFinite(curMs) &&
      Number.isFinite(expMs) &&
      curMs > expMs
    ) {
      const latest = existingReports[0];
      const msg = latest
        ? `This shift was already closed by ${latest.closedBy} at ${new Date(latest.closedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. Shift summary has been refreshed.`
        : 'This shift was already closed on another device. Shift summary has been refreshed.';
      throw new ShiftAlreadyClosedError(msg, latest);
    }
  }

  const [report, sales, inventory, recipes, menu] = await Promise.all([
    buildShiftReport(),
    db.sales.toArray(),
    db.inventory.toArray(),
    db.recipes.toArray(),
    safeToArray<MenuItem>(db.menu),
  ]);

  const parsedStartMs = Date.parse(report.startedAt);
  const nowMs = Number.isFinite(parsedStartMs) ? Math.max(Date.now(), parsedStartMs + 1000) : Date.now();
  const now = new Date(nowMs).toISOString();

  const shiftSales = getCurrentShiftSales(sales, report.startedAt);
  const inventoryById = new Map(inventory.map((item) => [item.id, item]));
  const menuById = new Map(menu.map((m) => [m.id, m]));
  const uniqueCustomerCount = buildShiftCustomers(shiftSales).length;

  const countedCash =
    blindInput?.countedCash !== undefined
      ? Math.max(0, roundTwo(blindInput.countedCash))
      : roundTwo(report.expectedDrawerCash);
  const { variance } = computeDrawerVariance(report.expectedDrawerCash, countedCash);

  const record: ClosedShiftRecord = {
    id: `SHIFT_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
    startedAt: report.startedAt,
    closedAt: now,
    ...(report.openedBy ? { openedBy: report.openedBy } : {}),
    closedBy: user,
    role,
    openingCash: roundTwo(report.openingCash),
    expectedDrawerCash: roundTwo(report.expectedDrawerCash),
    countedCash,
    variance,
    netCash: roundTwo(report.netCash),
    cardCollected: roundTwo(report.cardCollected),
    onlineCollected: roundTwo(report.onlineCollected),
    totalSales: roundTwo(report.totalSales),
    orderCount: report.orderCount,
    denominations: blindInput?.denominations,
    looseCoins: blindInput?.looseCoins ? Math.max(0, roundTwo(blindInput.looseCoins)) : undefined,
    note: blindInput?.note?.trim() || undefined,
    dineIn: roundTwo(report.dineIn),
    takeaway: roundTwo(report.takeaway),
    delivery: roundTwo(report.delivery),
    totalDiscounts: roundTwo(report.totalDiscounts),
    discountedOrderCount: report.discountedOrderCount,
    discountsByStaff: report.discountsByStaff,
    priceOverrides: report.priceOverrides,
    categorySales: report.categorySales,
    consumedCost: roundTwo(report.consumedCost),
    grossProfit: roundTwo(report.grossProfit),
    shiftExpenses: roundTwo(report.shiftExpenses),
    netProfit: roundTwo(report.netProfit),
    uniqueCustomerCount,
  };

  const deletedIds = await getDeletedClosedShiftIds();
  const mergedReports = mergeClosedShiftReports<ClosedShiftRecord>([record], existingReports, deletedIds);
  const hadStockDeltas = Boolean(await db.settings.get(SHIFT_STOCK_DELTAS_KEY));
  const updatedSaleIds: number[] = [];

  await db.transaction('rw', db.sales, db.settings, async () => {
    await db.settings.put({
      key: CLOSED_SHIFT_REPORTS_KEY,
      value: JSON.stringify(mergedReports),
    });
    await db.settings.put({ key: SHIFT_START, value: now });
    await db.settings.delete(OPENING_CASH);
    await db.settings.delete(SHIFT_OPENED_BY_KEY);
    if (hadStockDeltas) {
      await clearShiftStockDeltas();
    }
    for (const sale of shiftSales) {
      if (sale.id != null) {
        const patch: Partial<Sale> = { shiftId: record.id };
        if (sale.lockedCost === undefined) {
          patch.lockedCost = computeSaleLiveCost(sale, recipes, inventoryById, menuById);
        }
        await db.sales.update(sale.id, patch);
        updatedSaleIds.push(sale.id);
      }
    }
  });

  await logAudit(
    'SHIFT_CLOSE',
    `Shift closed by ${user}: counted ${countedCash}, expected ${roundTwo(report.expectedDrawerCash)}, variance ${variance >= 0 ? `+${variance}` : variance}`,
    user,
  );
  if (!options?.skipSync) {
    const syncedToCloud = await pushShiftCloseSync(updatedSaleIds, wasSyncEnabled);
    return { ...record, syncedToCloud };
  }
  return record;
}

/**
 * Owner-only edit of an archived closed shift. Recomputes expected drawer cash & variance
 * automatically while preserving all orders, customers, and payment breakdowns.
 */
export async function updateClosedShift(
  shiftId: string,
  patch: UpdateClosedShiftInput,
  actorUsername: string,
  role?: UserRole | string,
): Promise<ClosedShiftRecord> {
  if (!canManageClosedShifts(role)) {
    throw new Error('Only the Owner can edit archived shifts.');
  }
  const wasSyncEnabled = isSyncEnabled();
  const reports = await getClosedShiftReports();
  const idx = reports.findIndex((r) => r.id === shiftId);
  if (idx < 0) throw new Error('Archived shift not found.');

  const current = reports[idx];
  const startedAt = patch.startedAt !== undefined ? patch.startedAt.trim() : current.startedAt;
  const closedAt = patch.closedAt !== undefined ? patch.closedAt.trim() : current.closedAt;
  const startMs = Date.parse(startedAt);
  const closeMs = Date.parse(closedAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(closeMs)) {
    throw new Error('Enter valid start and close dates/times.');
  }
  if (closeMs < startMs) {
    throw new Error('Shift close time cannot be earlier than start time.');
  }

  const closedBy = patch.closedBy !== undefined ? patch.closedBy.trim() : current.closedBy;
  if (!closedBy) {
    throw new Error('Closed by name is required.');
  }
  const openedBy = patch.openedBy !== undefined ? patch.openedBy.trim() : current.openedBy;

  const parseNonNeg = (raw: number | undefined, fallback: number, label: string): number => {
    const val = raw !== undefined ? Number(raw) : fallback;
    if (!Number.isFinite(val) || val < 0) {
      throw new Error(`${label} must be zero or a positive amount.`);
    }
    return roundTwo(val);
  };

  const openingCash = parseNonNeg(patch.openingCash, current.openingCash, 'Opening cash');
  const countedCash = parseNonNeg(patch.countedCash, current.countedCash, 'Counted drawer cash');
  const totalSales = parseNonNeg(patch.totalSales, current.totalSales, 'Total sales');
  const netCash = parseNonNeg(patch.netCash, current.netCash, 'Net cash');
  const cardCollected = parseNonNeg(patch.cardCollected, current.cardCollected, 'Card collected');
  const onlineCollected = parseNonNeg(patch.onlineCollected, current.onlineCollected, 'Online collected');
  const orderCountRaw = patch.orderCount !== undefined ? Number(patch.orderCount) : current.orderCount;
  if (!Number.isFinite(orderCountRaw) || orderCountRaw < 0) {
    throw new Error('Order count must be zero or a positive number.');
  }
  const orderCount = Math.floor(orderCountRaw);

  const dineIn = patch.dineIn !== undefined ? parseNonNeg(patch.dineIn, current.dineIn ?? 0, 'Dine-in sales') : current.dineIn;
  const takeaway =
    patch.takeaway !== undefined ? parseNonNeg(patch.takeaway, current.takeaway ?? 0, 'Takeaway sales') : current.takeaway;
  const delivery =
    patch.delivery !== undefined ? parseNonNeg(patch.delivery, current.delivery ?? 0, 'Delivery sales') : current.delivery;
  const totalDiscounts =
    patch.totalDiscounts !== undefined
      ? parseNonNeg(patch.totalDiscounts, current.totalDiscounts ?? 0, 'Total discounts')
      : current.totalDiscounts;
  const discountedOrderCount =
    patch.discountedOrderCount !== undefined
      ? Math.floor(parseNonNeg(patch.discountedOrderCount, current.discountedOrderCount ?? 0, 'Discounted orders'))
      : current.discountedOrderCount;
  const uniqueCustomerCount =
    patch.uniqueCustomerCount !== undefined
      ? Math.floor(parseNonNeg(patch.uniqueCustomerCount, current.uniqueCustomerCount ?? 0, 'Customer count'))
      : current.uniqueCustomerCount;

  const expectedDrawerCash = roundTwo(openingCash + netCash);
  const { variance } = computeDrawerVariance(expectedDrawerCash, countedCash);
  const hasCostTracking = current.consumedCost !== undefined || current.grossProfit !== undefined;
  const grossProfit = hasCostTracking ? roundTwo(totalSales - (Number(current.consumedCost) || 0)) : current.grossProfit;
  const netProfit =
    current.netProfit !== undefined || hasCostTracking || current.shiftExpenses !== undefined
      ? roundTwo((grossProfit ?? totalSales - (Number(current.consumedCost) || 0)) - (Number(current.shiftExpenses) || 0))
      : current.netProfit;
  const noteTrimmed = patch.note !== undefined ? patch.note.trim() : current.note;

  const updated: ClosedShiftRecord = {
    ...current,
    startedAt: new Date(startMs).toISOString(),
    closedAt: new Date(closeMs).toISOString(),
    ...(openedBy ? { openedBy } : { openedBy: undefined }),
    closedBy,
    openingCash,
    expectedDrawerCash,
    countedCash,
    variance,
    totalSales,
    orderCount,
    netCash,
    cardCollected,
    onlineCollected,
    ...(dineIn !== undefined ? { dineIn } : {}),
    ...(takeaway !== undefined ? { takeaway } : {}),
    ...(delivery !== undefined ? { delivery } : {}),
    ...(totalDiscounts !== undefined ? { totalDiscounts } : {}),
    ...(discountedOrderCount !== undefined ? { discountedOrderCount } : {}),
    ...(uniqueCustomerCount !== undefined ? { uniqueCustomerCount } : {}),
    ...(grossProfit !== undefined ? { grossProfit } : {}),
    ...(netProfit !== undefined ? { netProfit } : {}),
    ...(noteTrimmed ? { note: noteTrimmed } : { note: undefined }),
    updatedAt: new Date().toISOString(),
    editedBy: actorUsername,
  };
  if (!updated.openedBy) delete updated.openedBy;
  if (!updated.note) delete updated.note;

  const nextReports = [...reports];
  nextReports[idx] = updated;
  nextReports.sort((a, b) => Date.parse(String(b.closedAt || '')) - Date.parse(String(a.closedAt || '')));

  await db.settings.put({
    key: CLOSED_SHIFT_REPORTS_KEY,
    value: JSON.stringify(nextReports),
  });

  await logAudit(
    'SHIFT_EDIT',
    `Edited shift ${shiftId} (closedBy ${updated.closedBy}, sales ${totalSales}, orders ${orderCount}, opening ${openingCash}, counted ${countedCash}, variance ${variance >= 0 ? `+${variance}` : variance})`,
    actorUsername,
  );
  await pushShiftSettingsSync([CLOSED_SHIFT_REPORTS_KEY], wasSyncEnabled).catch(() => false);
  return updated;
}

/**
 * Owner-only delete of an archived closed-shift entry (e.g. accidental duplicate).
 * Writes a synced tombstone ID so other devices never resurrect it. Orders and customers
 * are NEVER deleted or modified.
 */
export async function deleteClosedShift(
  shiftId: string,
  actorUsername: string,
  role?: UserRole | string,
): Promise<{ deleted: ClosedShiftRecord; remainingCount: number }> {
  if (!canManageClosedShifts(role)) {
    throw new Error('Only the Owner can delete archived shifts.');
  }
  const wasSyncEnabled = isSyncEnabled();
  const [reports, existingDeleted] = await Promise.all([
    getClosedShiftReports(),
    getDeletedClosedShiftIds(),
  ]);
  const target = reports.find((r) => r.id === shiftId);
  if (!target) throw new Error('Archived shift not found.');

  const remaining = reports.filter((r) => r.id !== shiftId);
  const nextDeleted = mergeDeletedClosedShiftIds(existingDeleted, [shiftId]);

  await db.transaction('rw', db.settings, async () => {
    await db.settings.put({
      key: DELETED_CLOSED_SHIFT_IDS_KEY,
      value: JSON.stringify(nextDeleted),
    });
    await db.settings.put({
      key: CLOSED_SHIFT_REPORTS_KEY,
      value: JSON.stringify(remaining),
    });
  });

  await logAudit(
    'SHIFT_DELETE',
    `Deleted archived shift ${shiftId} (closed by ${target.closedBy}, ${target.orderCount} orders, Rs ${target.totalSales}). All orders & customers preserved.`,
    actorUsername,
  );
  await pushShiftSettingsSync([DELETED_CLOSED_SHIFT_IDS_KEY, CLOSED_SHIFT_REPORTS_KEY], wasSyncEnabled).catch(
    () => false,
  );
  return { deleted: target, remainingCount: remaining.length };
}

export interface ShiftReport {
  startedAt: string;
  openingCash: number;
  openedBy?: string;
  totalSales: number;
  orderCount: number;
  packingCharges: number;
  tax: number;
  otherCharges: number;
  dineIn: number;
  takeaway: number;
  delivery: number;
  categorySales: CategorySalesRow[];
  cashCollected: number;
  changeGiven: number;
  netCash: number;
  cardCollected: number;
  onlineCollected: number;
  expectedDrawerCash: number;
  discountsByStaff: Array<{ user: string; amount: number }>;
  totalDiscounts: number;
  discountedOrderCount: number;
  priceOverrides: PriceOverrideSummary;
  ingredients: IngredientUsage[];
  consumedCost: number;
  grossProfit: number;
  shiftExpenses: number;
  netProfit: number;
}

export async function buildShiftReport(): Promise<ShiftReport> {
  const [startedAt, openingCash, storedOpenedBy, sales, inventory, recipes, expenses, menu, categories] = await Promise.all([
    getShiftStart(),
    getOpeningCash(),
    getShiftOpenedBy(),
    db.sales.toArray(),
    db.inventory.toArray(),
    db.recipes.toArray(),
    db.expenses.toArray(),
    safeToArray<MenuItem>(db.menu),
    safeToArray<Category>(db.categories),
  ]);

  const from = new Date(startedAt).getTime();
  const shiftSales = getCurrentShiftSales(sales, startedAt);
  const earliestSaleUser = shiftSales[shiftSales.length - 1]?.serverUser?.trim() || '';
  const openedBy = storedOpenedBy || earliestSaleUser || '';
  const sum = (pick: (sale: Sale) => number) => shiftSales.reduce((total, sale) => total + pick(sale), 0);

  const totalSales = sum((s) => Math.max(0, (Number(s.total) || 0) - (Number(s.refundedAmount) || 0)));
  const cashCollected = sum((sale) =>
    (sale.payments || []).reduce((total, payment) => {
      if ((payment.method || 'Cash') !== 'Cash') return total;
      return total + (Number(payment.cashGiven ?? payment.amount ?? 0) || 0);
    }, 0),
  );
  const changeGiven = sum((s) => Number(s.totalChange) || 0);
  const rawCardCollected = sum((sale) =>
    (sale.payments || []).reduce((total, payment) => {
      if (payment.method !== 'Card') return total;
      return total + (Number(payment.amount) || 0);
    }, 0),
  );
  const rawOnlineCollected = sum((sale) =>
    (sale.payments || []).reduce((total, payment) => {
      if (payment.method !== 'Online') return total;
      return total + (Number(payment.amount) || 0);
    }, 0),
  );

  let cashRefunded = 0;
  let cardRefunded = 0;
  let onlineRefunded = 0;
  for (const sale of shiftSales) {
    const allocated = allocateSaleRefundsByMethod(sale);
    cashRefunded = roundTwo(cashRefunded + allocated.cashRefunded);
    cardRefunded = roundTwo(cardRefunded + allocated.cardRefunded);
    onlineRefunded = roundTwo(onlineRefunded + allocated.onlineRefunded);
  }
  const netCash = roundTwo(cashCollected - changeGiven - cashRefunded);
  const cardCollected = roundTwo(Math.max(0, rawCardCollected - cardRefunded));
  const onlineCollected = roundTwo(Math.max(0, rawOnlineCollected - onlineRefunded));
  const expectedDrawerCash = roundTwo(openingCash + netCash);

  const staffDiscounts = new Map<string, number>();
  let totalDiscounts = 0;
  let discountedOrderCount = 0;
  for (const sale of shiftSales) {
    const amount = Number(sale.discountAmount) || ((Number(sale.subtotal) || 0) * (Number(sale.discountPercent) || 0)) / 100;
    totalDiscounts += amount;
    if (amount <= 0) continue;
    discountedOrderCount++;
    const user = sale.serverUser || 'Staff';
    staffDiscounts.set(user, (staffDiscounts.get(user) || 0) + amount);
  }

  const menuById = new Map(menu.map((m) => [m.id, m]));
  const { ingredients, consumedCost } = computeShiftUsage(shiftSales, recipes, inventory, {}, menuById);
  const priceOverrides = summarizeSalesPriceOverrides(shiftSales);
  const shiftExpenses = expenses
    .filter((e: Expense) => isApproved(e) && new Date(e.timestamp).getTime() >= from)
    .reduce((total, e) => total + (Number(e.amount) || 0), 0);
  const grossProfit = totalSales - consumedCost;
  const netProfit = grossProfit - shiftExpenses;

  return {
    startedAt,
    openingCash,
    openedBy,
    totalSales,
    orderCount: shiftSales.length,
    packingCharges: sum((s) => Number(s.packingCharge) || 0),
    tax: sum((s) => Number(s.taxAmount) || 0),
    otherCharges: sum((s) => Number(s.otherCharge) || 0),
    dineIn: sum((s) => (s.orderType === 'DINE_IN' ? Math.max(0, (Number(s.total) || 0) - (Number(s.refundedAmount) || 0)) : 0)),
    takeaway: sum((s) => (s.orderType === 'TAKEAWAY' ? Math.max(0, (Number(s.total) || 0) - (Number(s.refundedAmount) || 0)) : 0)),
    delivery: sum((s) => (s.orderType === 'DELIVERY' ? Math.max(0, (Number(s.total) || 0) - (Number(s.refundedAmount) || 0)) : 0)),
    categorySales: computeCategoryBreakdown(shiftSales, menu, categories),
    cashCollected,
    changeGiven,
    netCash,
    cardCollected,
    onlineCollected,
    expectedDrawerCash,
    discountsByStaff: [...staffDiscounts].map(([user, amount]) => ({ user, amount })),
    totalDiscounts,
    discountedOrderCount,
    priceOverrides,
    ingredients,
    consumedCost,
    grossProfit,
    shiftExpenses,
    netProfit,
  };
}
