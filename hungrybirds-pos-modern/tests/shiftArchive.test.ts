import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/lib/db';
import {
  buildShiftCustomers,
  normalizePhone,
  reconcileCustomersFromSales,
  saleCustomerPhone,
} from '../src/lib/customers';
import {
  closeShift,
  CLOSED_SHIFT_REPORTS_KEY,
  getClosedShiftReports,
  getCurrentShiftSales,
  getSalesForShift,
} from '../src/lib/shift';
import type { ClosedShiftRecord } from '../src/lib/shift';
import type { Customer, Sale } from '../src/lib/db/types';

function makeSale(overrides: Partial<Sale> & { id: number }): Sale {
  return {
    timestamp: '2026-12-08T12:00:00.000Z',
    orderType: 'DELIVERY',
    serverUser: 'cashier1',
    items: [{ id: 'm1', menuItemId: 'm1', categoryId: 'cat_b', categoryName: 'Burgers', name: 'Zinger', price: 700, qty: 1 }],
    subtotal: 700,
    discountPercent: 0,
    discountAmount: 0,
    deliveryCharge: 50,
    packingCharge: 0,
    taxPercent: 0,
    taxAmount: 0,
    otherCharge: 0,
    total: 750,
    payments: [{ method: 'Cash', amount: 750 }],
    totalReceived: 750,
    totalChange: 0,
    ...overrides,
  };
}

describe('Permanent shift archive, customer CRM recovery & phone normalization', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('normalizes customer phone numbers across spaces, dashes, and country prefixes', () => {
    expect(normalizePhone('0309 2612601')).toBe('03092612601');
    expect(normalizePhone('0300-1234567')).toBe('03001234567');
    expect(normalizePhone('+92 300 1234567')).toBe('923001234567');
    expect(normalizePhone('123')).toBe('');
    expect(normalizePhone('')).toBe('');
    expect(
      saleCustomerPhone(makeSale({ id: 1, deliveryInfo: { name: 'Ahsan Sab', phone: '0309 2612601' } })),
    ).toBe('03092612601');
  });

  it('keeps sales & customers untouched on closeShift, stamps shiftId, stores full shift metrics, and never caps at 50 shifts', async () => {
    const preExisting52: ClosedShiftRecord[] = Array.from({ length: 52 }, (_, idx) => ({
      id: `SHIFT_OLD_${idx}`,
      startedAt: '2026-11-01T08:00:00.000Z',
      closedAt: '2026-11-01T16:00:00.000Z',
      closedBy: 'owner',
      openingCash: 1000,
      expectedDrawerCash: 2000,
      countedCash: 2000,
      variance: 0,
      netCash: 1000,
      cardCollected: 0,
      onlineCollected: 0,
      totalSales: 1000,
      orderCount: 2,
    }));

    const salesStore = new Map<number, Sale>([
      [
        10,
        makeSale({
          id: 10,
          timestamp: '2026-12-08T11:00:00.000Z',
          orderType: 'DELIVERY',
          deliveryInfo: { name: 'Ahsan Sab', phone: '0309 2612601', address: 'Phase 5' },
          total: 880,
          payments: [{ method: 'Cash', amount: 880 }],
          totalReceived: 880,
          items: [
            {
              id: 'b1',
              menuItemId: 'b1',
              categoryId: 'cat_b',
              categoryName: 'Burgers',
              name: 'Stacker Burger',
              price: 750,
              originalPrice: 700,
              qty: 1,
            },
          ],
          subtotal: 750,
        }),
      ],
      [
        11,
        makeSale({
          id: 11,
          timestamp: '2026-12-08T12:00:00.000Z',
          orderType: 'TAKEAWAY',
          customer: { name: 'Bilal', phone: '0321-1112223' },
          total: 500,
          payments: [{ method: 'Online', amount: 500 }],
          totalReceived: 500,
        }),
      ],
    ]);

    const settingsMap = new Map<string, any>([
      ['shiftStartTime', { key: 'shiftStartTime', value: '2026-12-08T08:00:00.000Z' }],
      ['shiftOpeningCash', { key: 'shiftOpeningCash', value: '2000' }],
      [CLOSED_SHIFT_REPORTS_KEY, { key: CLOSED_SHIFT_REPORTS_KEY, value: JSON.stringify(preExisting52) }],
    ]);

    const salesDeleteSpy = vi.spyOn(db.sales, 'delete').mockImplementation(async () => undefined);
    const salesClearSpy = vi.spyOn(db.sales, 'clear').mockImplementation(async () => undefined);
    const custDeleteSpy = vi.spyOn(db.customers, 'delete').mockImplementation(async () => undefined);
    const custClearSpy = vi.spyOn(db.customers, 'clear').mockImplementation(async () => undefined);

    vi.spyOn(db.settings, 'get').mockImplementation(async (k: string) => settingsMap.get(k));
    vi.spyOn(db.settings, 'put').mockImplementation(async (row: any) => {
      settingsMap.set(row.key, row);
      return row.key;
    });
    vi.spyOn(db.settings, 'delete').mockImplementation(async (k: string) => {
      settingsMap.delete(k);
    });
    vi.spyOn(db.sales, 'toArray').mockImplementation(async () => [...salesStore.values()]);
    vi.spyOn(db.sales, 'update').mockImplementation(async (id: number, patch: any) => {
      const existing = salesStore.get(id);
      if (existing) salesStore.set(id, { ...existing, ...patch });
      return 1;
    });
    vi.spyOn(db.inventory, 'toArray').mockResolvedValue([]);
    vi.spyOn(db.recipes, 'toArray').mockResolvedValue([]);
    vi.spyOn(db.expenses, 'toArray').mockResolvedValue([
      { id: 1, timestamp: '2026-12-08T10:30:00.000Z', category: 'Ice', amount: 100, addedBy: 'owner', status: 'APPROVED' } as any,
    ]);
    vi.spyOn(db.menu, 'toArray').mockResolvedValue([]);
    vi.spyOn(db.categories, 'toArray').mockResolvedValue([{ id: 'cat_b', name: 'Burgers' }]);
    vi.spyOn(db.auditLogs, 'add').mockResolvedValue(1);
    vi.spyOn(db, 'transaction').mockImplementation((async (...args: any[]) => {
      const fn = args[args.length - 1];
      return fn();
    }) as any);

    const closed = await closeShift('owner', { countedCash: 2880 }, 'OWNER');

    // Sales and customers are NEVER deleted on shift close
    expect(salesDeleteSpy).not.toHaveBeenCalled();
    expect(salesClearSpy).not.toHaveBeenCalled();
    expect(custDeleteSpy).not.toHaveBeenCalled();
    expect(custClearSpy).not.toHaveBeenCalled();

    // Full shift snapshot stored without 50-record cap (52 + 1 = 53)
    const archived = await getClosedShiftReports();
    expect(archived).toHaveLength(53);
    expect(closed).toMatchObject({
      totalSales: 1380,
      orderCount: 2,
      delivery: 880,
      takeaway: 500,
      netCash: 880,
      onlineCollected: 500,
      shiftExpenses: 100,
      netProfit: 1280,
      uniqueCustomerCount: 2,
    });
    expect(closed.priceOverrides).toMatchObject({ profit: 50, loss: 0, net: 50 });

    // Sales stamped permanently with shiftId and excluded from newly started shift
    expect(salesStore.get(10)?.shiftId).toBe(closed.id);
    expect(salesStore.get(11)?.shiftId).toBe(closed.id);
    expect(getSalesForShift([...salesStore.values()], closed)).toHaveLength(2);
    expect(getCurrentShiftSales([...salesStore.values()], closed.closedAt)).toHaveLength(0);
  });

  it('matches legacy closed shifts by timestamp window when sale.shiftId is missing', () => {
    const legacyShift: ClosedShiftRecord = {
      id: 'SHIFT_LEGACY',
      startedAt: '2026-11-20T08:00:00.000Z',
      closedAt: '2026-11-20T22:00:00.000Z',
      closedBy: 'mgr',
      openingCash: 0,
      expectedDrawerCash: 0,
      countedCash: 0,
      variance: 0,
      netCash: 0,
      cardCollected: 0,
      onlineCollected: 0,
      totalSales: 750,
      orderCount: 1,
    };
    const sales = [
      makeSale({ id: 1, timestamp: '2026-11-20T15:00:00.000Z' }),
      makeSale({ id: 2, timestamp: '2026-11-21T09:00:00.000Z', shiftId: 'SHIFT_NEW' }),
      makeSale({ id: 3, timestamp: '2026-11-20T18:00:00.000Z', shiftId: 'SHIFT_OTHER' }),
    ];

    expect(getSalesForShift(sales, legacyShift).map((s) => s.id)).toEqual([1]);
  });

  it('rebuilds missing customers from sales across shifts while preserving custom names and local zero-sale profiles', async () => {
    const custStore = new Map<string, Customer>([
      [
        '03001112223',
        {
          id: '03001112223',
          phone: '03001112223',
          name: 'VIP Sara (Edited)',
          totalOrders: 1,
          totalSpent: 500,
          loyaltyPoints: 50, // keep higher custom loyalty balance
          createdAt: '2026-11-01T00:00:00.000Z',
          updatedAt: '2026-11-01T00:00:00.000Z',
        },
      ],
      [
        '03459998887',
        {
          id: '03459998887',
          phone: '03459998887',
          name: 'Local Only Walk-In',
          totalOrders: 0,
          totalSpent: 0,
          loyaltyPoints: 0,
          createdAt: '2026-11-01T00:00:00.000Z',
          updatedAt: '2026-11-01T00:00:00.000Z',
        },
      ],
    ]);

    const mockSales: Sale[] = [
      makeSale({
        id: 214,
        timestamp: '2026-12-07T15:03:44.000Z',
        deliveryInfo: { name: 'Ahsan Sab', phone: '0309 2612601', address: 'Al Raheem Phase 5' },
        total: 880,
      }),
      makeSale({
        id: 215,
        timestamp: '2026-12-08T15:03:44.000Z',
        deliveryInfo: { name: 'Ahsan', phone: '0309-2612601' },
        total: 1000,
        refundedAmount: 200,
      }),
      makeSale({
        id: 216,
        timestamp: '2026-12-08T16:00:00.000Z',
        orderType: 'DINE_IN',
        customer: { name: 'Sara', phone: '0300 1112223' },
        total: 900,
      }),
    ];

    vi.spyOn(db.sales, 'toArray').mockResolvedValue(mockSales);
    vi.spyOn(db.customers, 'toArray').mockImplementation(async () => [...custStore.values()]);
    vi.spyOn(db.customers, 'put').mockImplementation(async (row: Customer) => {
      custStore.set(row.id, row);
      return row.id;
    });

    const firstPass = await reconcileCustomersFromSales();
    expect(firstPass).toBe(2);

    // Recovered formatted-phone customer across 2 orders (880 + (1000 - 200 refund) = 1680)
    expect(custStore.get('03092612601')).toMatchObject({
      phone: '03092612601',
      name: 'Ahsan',
      totalOrders: 2,
      totalSpent: 1680,
    });
    // Preserved custom edited name & higher manual loyalty points
    expect(custStore.get('03001112223')).toMatchObject({
      name: 'VIP Sara (Edited)',
      totalOrders: 1,
      totalSpent: 900,
      loyaltyPoints: 50,
    });
    // Preserved zero-sale local profile
    expect(custStore.has('03459998887')).toBe(true);

    // Idempotent second run makes 0 redundant writes
    expect(await reconcileCustomersFromSales()).toBe(0);

    // Per-shift unique customer aggregation (includes name-only takeaway too)
    const shiftCusts = buildShiftCustomers([
      ...mockSales,
      makeSale({ id: 217, orderType: 'TAKEAWAY', customer: { name: 'Walkin Hamza' }, total: 450 }),
    ]);
    expect(shiftCusts).toHaveLength(3);
    expect(shiftCusts[0]).toMatchObject({ phone: '03092612601', orderCount: 2, totalSpent: 1680 });
  });
});
