import { afterEach, describe, expect, it, vi } from 'vitest';
import { getAnalyticsForFilter, getPnlForFilter } from '../src/lib/analytics';
import {
  buildBucketsForWindow,
  defaultAnalyticsFilter,
  isOvernightTimeWindow,
  resolveAnalyticsTimeWindow,
  shiftLocalDateIso,
} from '../src/lib/analyticsFilter';
import { db } from '../src/lib/db';
import type { Expense, InventoryItem, MenuItem, Recipe, Sale } from '../src/lib/db/types';
import { CLOSED_SHIFT_REPORTS_KEY } from '../src/lib/shift';
import type { ClosedShiftRecord } from '../src/lib/shift';

function localIso(y: number, m: number, d: number, h: number, min = 0): string {
  return new Date(y, m - 1, d, h, min, 0, 0).toISOString();
}

const ARCHIVED_SHIFT: ClosedShiftRecord = {
  id: 'SHIFT_1',
  startedAt: localIso(2026, 12, 11, 17, 0),
  closedAt: localIso(2026, 12, 12, 3, 0),
  closedBy: 'zainab',
  openingCash: 2000,
  expectedDrawerCash: 5500,
  countedCash: 5500,
  variance: 0,
  netCash: 3500,
  cardCollected: 0,
  onlineCollected: 0,
  totalSales: 3500,
  orderCount: 2,
};

const CURRENT_SHIFT_START = localIso(2026, 12, 12, 17, 0);
const NOW = new Date(2026, 11, 13, 2, 15, 0, 0);

function makeSale(partial: Partial<Sale> & Pick<Sale, 'id' | 'timestamp' | 'total'>): Sale {
  return {
    orderType: 'DINE_IN',
    serverUser: 'owner',
    items: [
      {
        id: 'm1',
        menuItemId: 'm1',
        name: 'Zinger Burger',
        categoryId: 'cat_ff',
        categoryName: 'Fast Food',
        price: partial.total,
        qty: 1,
      },
    ],
    subtotal: partial.total,
    discountPercent: 0,
    discountAmount: 0,
    deliveryCharge: 0,
    packingCharge: 0,
    taxPercent: 0,
    taxAmount: 0,
    otherCharge: 0,
    payments: [{ method: 'Cash', amount: partial.total }],
    totalReceived: partial.total,
    totalChange: 0,
    ...partial,
  };
}

describe('analyticsFilter & shift/day/time Analytics & P&L queries (Slice 55)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('defaults to Current Active Shift and resolves day stepping, overnight windows, ranges, and quick presets', () => {
    expect(defaultAnalyticsFilter()).toEqual({ mode: 'shift', shiftId: 'CURRENT' });
    expect(shiftLocalDateIso('2026-12-13', -1)).toBe('2026-12-12');
    expect(shiftLocalDateIso('2026-12-13', 1)).toBe('2026-12-14');

    expect(isOvernightTimeWindow('18:00', '03:00')).toBe(true);
    expect(isOvernightTimeWindow('12:00', '23:00')).toBe(false);

    const overnight = resolveAnalyticsTimeWindow(
      { mode: 'day', date: '2026-12-12', fromTime: '18:00', toTime: '03:00' },
      { currentShiftStart: CURRENT_SHIFT_START, closedShifts: [ARCHIVED_SHIFT], now: NOW },
    );
    expect(overnight.crossesMidnight).toBe(true);
    expect(overnight.from).toBe(new Date(2026, 11, 12, 18, 0, 0, 0).getTime());
    expect(overnight.to).toBe(new Date(2026, 11, 13, 3, 0, 59, 999).getTime());
    expect(overnight.detail).toContain('6:00 PM – 3:00 AM (+1 day)');

    const hourly = buildBucketsForWindow(overnight);
    expect(hourly.granularity).toBe('hourly');
    expect(hourly.buckets.length).toBeGreaterThanOrEqual(9);

    const swappedRange = resolveAnalyticsTimeWindow(
      { mode: 'range', startDate: '2026-12-13', endDate: '2026-12-08' },
      { currentShiftStart: CURRENT_SHIFT_START, closedShifts: [ARCHIVED_SHIFT], now: NOW },
    );
    expect(swappedRange.from).toBe(new Date(2026, 11, 8, 0, 0, 0, 0).getTime());
    expect(swappedRange.to).toBe(new Date(2026, 11, 13, 23, 59, 59, 999).getTime());
    const daily = buildBucketsForWindow(swappedRange);
    expect(daily.granularity).toBe('daily');
    expect(daily.buckets).toHaveLength(6);

    const closedWin = resolveAnalyticsTimeWindow(
      { mode: 'shift', shiftId: 'SHIFT_1' },
      { currentShiftStart: CURRENT_SHIFT_START, closedShifts: [ARCHIVED_SHIFT], now: NOW },
    );
    expect(closedWin.kind).toBe('closed-shift');
    expect(closedWin.crossesMidnight).toBe(true);
    expect(closedWin.detail).toBe('Closed by zainab');
  });

  it('filters Sales Analytics & P&L accurately for Current Shift, Closed Shift, and overnight Day+Time windows', async () => {
    const sales: Sale[] = [
      // Closed shift sales
      makeSale({
        id: 1,
        shiftId: 'SHIFT_1',
        timestamp: localIso(2026, 12, 11, 20, 0),
        total: 1500,
        lockedCost: 600,
        customer: { name: 'Ahmed', phone: '03001111111' },
      }),
      makeSale({
        id: 2,
        shiftId: 'SHIFT_1',
        timestamp: localIso(2026, 12, 12, 1, 30),
        total: 2000,
        discountAmount: 200,
        lockedCost: 800,
        customer: { name: 'Bilal', phone: '03002222222' },
      }),
      // Afternoon sale between shifts (Dec 12 15:00 — outside Current Shift AND outside Dec 12 18:00->03:00)
      makeSale({
        id: 3,
        timestamp: localIso(2026, 12, 12, 15, 0),
        total: 900,
      }),
      // Current Active Shift sales (evening Dec 12 + after-midnight Dec 13)
      makeSale({
        id: 4,
        timestamp: localIso(2026, 12, 12, 22, 15),
        total: 1200,
        discountAmount: 100,
        customer: { name: 'Saad', phone: '03003333333' },
      }),
      makeSale({
        id: 5,
        timestamp: localIso(2026, 12, 13, 1, 45),
        total: 1800,
        customer: { name: 'Saad', phone: '03003333333' },
      }),
      // Voided order should be excluded from all reports
      makeSale({
        id: 6,
        timestamp: localIso(2026, 12, 13, 1, 50),
        total: 5000,
        voided: true,
      }),
    ];

    const expenses: Expense[] = [
      {
        id: 1,
        timestamp: localIso(2026, 12, 11, 23, 0),
        description: 'Ice block',
        amount: 300,
        category: 'Supplies',
        paymentMethod: 'Cash Drawer',
        user: 'owner',
        status: 'APPROVED',
      },
      {
        id: 2,
        timestamp: localIso(2026, 12, 12, 23, 30),
        description: 'Packaging bags',
        amount: 400,
        category: 'Supplies',
        paymentMethod: 'Cash Drawer',
        user: 'owner',
        status: 'APPROVED',
      },
      {
        id: 3,
        timestamp: localIso(2026, 12, 13, 0, 30),
        description: 'Unapproved claim',
        amount: 999,
        category: 'Other',
        paymentMethod: 'Petty Cash',
        user: 'manager',
        status: 'PENDING',
      },
    ];

    const menu: MenuItem[] = [{ id: 'm1', categoryId: 'cat_ff', name: 'Zinger Burger', price: 600 }];
    const inventory: InventoryItem[] = [{ id: 'inv_1', name: 'Chicken Patty', stock: 20, unit: 'pcs', cost: 200 }];
    const recipes: Recipe[] = [{ id: 1, menuItemId: 'm1', inventoryId: 'inv_1', qtyRequired: 1 }];

    vi.spyOn(db.sales, 'toArray').mockResolvedValue(sales);
    vi.spyOn(db.expenses, 'toArray').mockResolvedValue(expenses);
    vi.spyOn(db.customers, 'toArray').mockResolvedValue([]);
    vi.spyOn(db.menu, 'toArray').mockResolvedValue(menu);
    vi.spyOn(db.categories, 'toArray').mockResolvedValue([{ id: 'cat_ff', name: 'Fast Food' }]);
    vi.spyOn(db.inventory, 'toArray').mockResolvedValue(inventory);
    vi.spyOn(db.recipes, 'toArray').mockResolvedValue(recipes);
    vi.spyOn(db.settings, 'get').mockImplementation(async (key: string) => {
      if (key === 'shiftStartTime') return { key, value: CURRENT_SHIFT_START };
      if (key === CLOSED_SHIFT_REPORTS_KEY) return { key, value: JSON.stringify([ARCHIVED_SHIFT]) };
      return undefined;
    });

    // 1. Current Active Shift (orders 4 & 5 = Rs 3,000, live COGS = 2 * 200 = 400, approved expense = 400 -> net = 2200)
    const activeAnalytics = await getAnalyticsForFilter({ mode: 'shift', shiftId: 'CURRENT' }, undefined, NOW);
    expect(activeAnalytics.orderCount).toBe(2);
    expect(activeAnalytics.totalSales).toBe(3000);
    expect(activeAnalytics.totalDiscounts).toBe(100);
    expect(activeAnalytics.avgOrderValue).toBe(1500);
    expect(activeAnalytics.topCustomers[0]).toEqual({ name: 'Saad', metric: 2, detail: 3000 });

    const activePnl = await getPnlForFilter({ mode: 'shift', shiftId: 'CURRENT' }, NOW);
    expect(activePnl.orderCount).toBe(2);
    expect(activePnl.sales).toBe(3000);
    expect(activePnl.cogs).toBe(400);
    expect(activePnl.expenses).toBe(400);
    expect(activePnl.net).toBe(2200);

    // 2. Archived Closed Shift SHIFT_1 (orders 1 & 2 = Rs 3,500, locked COGS = 600 + 800 = 1400, expense = 300 -> net = 1800)
    const closedAnalytics = await getAnalyticsForFilter({ mode: 'shift', shiftId: 'SHIFT_1' }, undefined, NOW);
    expect(closedAnalytics.orderCount).toBe(2);
    expect(closedAnalytics.totalSales).toBe(3500);
    expect(closedAnalytics.totalDiscounts).toBe(200);

    const closedPnl = await getPnlForFilter({ mode: 'shift', shiftId: 'SHIFT_1' }, NOW);
    expect(closedPnl.orderCount).toBe(2);
    expect(closedPnl.sales).toBe(3500);
    expect(closedPnl.cogs).toBe(1400);
    expect(closedPnl.expenses).toBe(300);
    expect(closedPnl.net).toBe(1800);

    // 3. Overnight Day + Time window: 2026-12-12 18:00 -> 03:00 captures orders 4 & 5, excludes Dec 12 15:00 order #3
    const nightAnalytics = await getAnalyticsForFilter(
      { mode: 'day', date: '2026-12-12', fromTime: '18:00', toTime: '03:00' },
      undefined,
      NOW,
    );
    expect(nightAnalytics.crossesMidnight).toBe(true);
    expect(nightAnalytics.orderCount).toBe(2);
    expect(nightAnalytics.totalSales).toBe(3000);

    // 4. Full day Dec 12 includes order 2 (01:30), order 3 (15:00), and order 4 (22:15) = 2000 + 900 + 1200 = 4100
    const fullDayAnalytics = await getAnalyticsForFilter(
      { mode: 'day', date: '2026-12-12' },
      undefined,
      NOW,
    );
    expect(fullDayAnalytics.crossesMidnight).toBe(false);
    expect(fullDayAnalytics.orderCount).toBe(3);
    expect(fullDayAnalytics.totalSales).toBe(4100);
  });
});
