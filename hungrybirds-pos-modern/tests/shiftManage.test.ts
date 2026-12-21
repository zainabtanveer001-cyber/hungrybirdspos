import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  mergeClosedShiftReports,
  mergeDeletedClosedShiftIds,
  parseDeletedClosedShiftIds,
} from '../src/lib/syncMap';
import type { ClosedShiftRecord } from '../src/lib/shift';
import type { Sale } from '../src/lib/db/types';

const store = vi.hoisted(() => ({
  settings: new Map<string, { key: string; value: unknown }>(),
  sales: [] as Sale[],
  customers: [{ id: '03001234567', phone: '03001234567', name: 'Ali' }],
  audits: [] as Array<{ action: string; details: string; user: string }>,
  pushedKeys: [] as string[],
}));

vi.mock('../src/lib/db', () => ({
  db: {
    settings: {
      get: vi.fn(async (key: string) => store.settings.get(key)),
      put: vi.fn(async (row: { key: string; value: unknown }) => {
        store.settings.set(row.key, row);
        return row.key;
      }),
      delete: vi.fn(async (key: string) => {
        store.settings.delete(key);
      }),
    },
    sales: {
      toArray: vi.fn(async () => store.sales),
    },
    customers: {
      toArray: vi.fn(async () => store.customers),
    },
    transaction: vi.fn(async (...args: unknown[]) => {
      const fn = args[args.length - 1] as () => Promise<unknown>;
      return await fn();
    }),
  },
}));

vi.mock('../src/lib/audit', () => ({
  logAudit: vi.fn(async (action: string, details: string, user: string) => {
    store.audits.push({ action, details, user });
  }),
}));

vi.mock('../src/lib/sync', () => ({
  isSyncEnabled: vi.fn(() => true),
  pushShiftCloseSync: vi.fn(async () => true),
  pushShiftSettingsSync: vi.fn(async (keys: string[]) => {
    store.pushedKeys.push(...keys);
    return true;
  }),
  syncShiftState: vi.fn(async () => ({ synced: true })),
}));

import {
  CLOSED_SHIFT_REPORTS_KEY,
  DELETED_CLOSED_SHIFT_IDS_KEY,
  deleteClosedShift,
  findDuplicateClosedShiftIds,
  recalculateShiftTotalsFromSales,
  updateClosedShift,
} from '../src/lib/shift';

function makeShift(overrides: Partial<ClosedShiftRecord> = {}): ClosedShiftRecord {
  return {
    id: 'SHIFT_A',
    startedAt: '2026-12-17T08:00:00.000Z',
    closedAt: '2026-12-17T22:00:00.000Z',
    openedBy: 'cashier1',
    closedBy: 'manager1',
    role: 'MANAGER',
    openingCash: 5000,
    expectedDrawerCash: 25000,
    countedCash: 24500,
    variance: -500,
    netCash: 20000,
    cardCollected: 10000,
    onlineCollected: 6000,
    totalSales: 36000,
    orderCount: 18,
    consumedCost: 14000,
    grossProfit: 22000,
    shiftExpenses: 2000,
    netProfit: 20000,
    uniqueCustomerCount: 12,
    note: 'Handover note',
    ...overrides,
  };
}

describe('Shift archive duplicate detection, edit (with total sales), delete & tombstones', () => {
  beforeEach(() => {
    store.settings.clear();
    store.audits.length = 0;
    store.pushedKeys.length = 0;
    store.sales = [
      {
        id: 1,
        shiftId: 'SHIFT_A',
        timestamp: '2026-12-17T12:00:00.000Z',
        orderType: 'DELIVERY',
        serverUser: 'cashier1',
        items: [{ id: 'm1', menuItemId: 'm1', name: 'Burger', price: 1000, qty: 2 }],
        subtotal: 2000,
        discountPercent: 0,
        discountAmount: 200,
        deliveryCharge: 100,
        packingCharge: 0,
        taxPercent: 0,
        taxAmount: 0,
        otherCharge: 0,
        total: 1900,
        payments: [{ method: 'Cash', amount: 1900, cashGiven: 2000, change: 100 }],
        totalReceived: 2000,
        totalChange: 100,
        customer: { name: 'Ali', phone: '03001234567' },
      },
      {
        id: 2,
        shiftId: 'SHIFT_A',
        timestamp: '2026-12-17T15:00:00.000Z',
        orderType: 'TAKEAWAY',
        serverUser: 'cashier1',
        items: [{ id: 'm2', menuItemId: 'm2', name: 'Karahi', price: 3000, qty: 1 }],
        subtotal: 3000,
        discountPercent: 0,
        discountAmount: 0,
        deliveryCharge: 0,
        packingCharge: 0,
        taxPercent: 0,
        taxAmount: 0,
        otherCharge: 0,
        total: 3000,
        refundedAmount: 500,
        refunds: [{ id: 'r1', timestamp: '2026-12-17T16:00:00.000Z', amount: 500, reason: 'Partial', user: 'owner', method: 'Card' }],
        payments: [
          { method: 'Card', amount: 2000 },
          { method: 'Online', amount: 1000 },
        ],
        totalReceived: 3000,
        totalChange: 0,
        customer: { name: 'Sara', phone: '03219876543' },
      },
    ];
  });

  it('flags probable duplicate archived shifts without falsely flagging empty shifts on different days', () => {
    const s1 = makeShift({ id: 'SHIFT_1' });
    const s2DupWindow = makeShift({
      id: 'SHIFT_2',
      startedAt: '2026-12-17T08:00:30.000Z',
      closedAt: '2026-12-17T22:04:00.000Z',
      closedBy: 'owner',
    });
    const emptyDay1 = makeShift({
      id: 'EMPTY_1',
      startedAt: '2026-12-10T08:00:00.000Z',
      closedAt: '2026-12-10T18:00:00.000Z',
      totalSales: 0,
      orderCount: 0,
      countedCash: 0,
      netCash: 0,
    });
    const emptyDay2 = makeShift({
      id: 'EMPTY_2',
      startedAt: '2026-12-11T08:00:00.000Z',
      closedAt: '2026-12-11T18:00:00.000Z',
      totalSales: 0,
      orderCount: 0,
      countedCash: 0,
      netCash: 0,
    });

    const dupes = findDuplicateClosedShiftIds([s1, s2DupWindow, emptyDay1, emptyDay2]);
    expect(dupes.get('SHIFT_1')).toEqual(['SHIFT_2']);
    expect(dupes.get('SHIFT_2')).toEqual(['SHIFT_1']);
    expect(dupes.has('EMPTY_1')).toBe(false);
    expect(dupes.has('EMPTY_2')).toBe(false);
  });

  it('prefers newer updatedAt edits and excludes deleted tombstones in mergeClosedShiftReports', () => {
    expect(parseDeletedClosedShiftIds('["SHIFT_B", "SHIFT_A", "SHIFT_A", " "]')).toEqual(['SHIFT_A', 'SHIFT_B']);
    expect(mergeDeletedClosedShiftIds(['SHIFT_B'], '["SHIFT_C","SHIFT_B"]')).toEqual(['SHIFT_B', 'SHIFT_C']);

    const olderRemote = makeShift({
      id: 'SHIFT_1',
      totalSales: 50000,
      note: 'Old longer note for richness',
      denominations: { '5000': 5 },
      updatedAt: '2026-12-17T22:10:00.000Z',
    });
    const newerLocalEdit = makeShift({
      id: 'SHIFT_1',
      totalSales: 36000,
      note: undefined,
      denominations: undefined,
      updatedAt: '2026-12-18T01:00:00.000Z',
      editedBy: 'owner',
    });
    const deletedShift = makeShift({ id: 'SHIFT_DUP' });

    const merged = mergeClosedShiftReports<ClosedShiftRecord>(
      [newerLocalEdit],
      [olderRemote, deletedShift],
      ['SHIFT_DUP'],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe('SHIFT_1');
    expect(merged[0].totalSales).toBe(36000);
    expect(merged[0].editedBy).toBe('owner');
  });

  it('allows only OWNER to edit total sales/drawer figures and recalculates expected cash, variance & profit', async () => {
    const original = makeShift({ id: 'SHIFT_EDIT' });
    store.settings.set(CLOSED_SHIFT_REPORTS_KEY, {
      key: CLOSED_SHIFT_REPORTS_KEY,
      value: JSON.stringify([original]),
    });

    await expect(
      updateClosedShift('SHIFT_EDIT', { totalSales: 10000 }, 'manager1', 'MANAGER'),
    ).rejects.toThrow('Only the Owner');

    const updated = await updateClosedShift(
      'SHIFT_EDIT',
      {
        openingCash: 6000,
        countedCash: 28000,
        netCash: 22000,
        cardCollected: 8000,
        onlineCollected: 5000,
        totalSales: 35000,
        orderCount: 16,
        closedBy: 'owner',
        note: 'Fixed duplicate figure',
      },
      'owner',
      'OWNER',
    );

    expect(updated.totalSales).toBe(35000);
    expect(updated.orderCount).toBe(16);
    expect(updated.expectedDrawerCash).toBe(28000);
    expect(updated.variance).toBe(0);
    expect(updated.grossProfit).toBe(21000);
    expect(updated.netProfit).toBe(19000);
    expect(updated.editedBy).toBe('owner');
    expect(updated.updatedAt).toBeTruthy();
    expect(store.pushedKeys).toEqual([CLOSED_SHIFT_REPORTS_KEY]);
    expect(store.audits.some((a) => a.action === 'SHIFT_EDIT' && a.details.includes('sales 35000'))).toBe(true);
  });

  it('recalculates exact shift sales, tenders, discounts, customers, and profit from linked orders', () => {
    const shift = makeShift({ id: 'SHIFT_A', openingCash: 1000, countedCash: 2900, consumedCost: 1500, shiftExpenses: 400 });
    const calc = recalculateShiftTotalsFromSales(shift, store.sales);

    expect(calc.matchedOrders).toBe(2);
    expect(calc.orderCount).toBe(2);
    expect(calc.totalSales).toBe(4400); // 1900 + (3000 - 500)
    expect(calc.netCash).toBe(1900); // 2000 - 100
    expect(calc.cardCollected).toBe(1500); // 2000 - 500 Card refund
    expect(calc.onlineCollected).toBe(1000);
    expect(calc.delivery).toBe(1900);
    expect(calc.takeaway).toBe(2500);
    expect(calc.totalDiscounts).toBe(200);
    expect(calc.discountedOrderCount).toBe(1);
    expect(calc.uniqueCustomerCount).toBe(2);
    expect(calc.expectedDrawerCash).toBe(2900);
    expect(calc.variance).toBe(0);
    expect(calc.grossProfit).toBe(2900);
    expect(calc.netProfit).toBe(2500);
  });

  it('allows only OWNER to delete a duplicate shift with a synced tombstone while preserving all orders & customers', async () => {
    store.settings.set(CLOSED_SHIFT_REPORTS_KEY, {
      key: CLOSED_SHIFT_REPORTS_KEY,
      value: JSON.stringify([makeShift({ id: 'SHIFT_KEEP' }), makeShift({ id: 'SHIFT_DUP' })]),
    });

    await expect(deleteClosedShift('SHIFT_DUP', 'manager1', 'MANAGER')).rejects.toThrow('Only the Owner');

    const res = await deleteClosedShift('SHIFT_DUP', 'owner', 'OWNER');
    expect(res.deleted.id).toBe('SHIFT_DUP');
    expect(res.remainingCount).toBe(1);

    const savedReports = JSON.parse(String(store.settings.get(CLOSED_SHIFT_REPORTS_KEY)?.value));
    expect(savedReports.map((r: ClosedShiftRecord) => r.id)).toEqual(['SHIFT_KEEP']);

    const savedTombstones = JSON.parse(String(store.settings.get(DELETED_CLOSED_SHIFT_IDS_KEY)?.value));
    expect(savedTombstones).toEqual(['SHIFT_DUP']);

    // Tombstone pushed BEFORE closedShiftReports so other devices never resurrect the deleted shift
    expect(store.pushedKeys).toEqual([DELETED_CLOSED_SHIFT_IDS_KEY, CLOSED_SHIFT_REPORTS_KEY]);

    // Orders & customers remain completely untouched
    expect(store.sales).toHaveLength(2);
    expect(store.customers).toHaveLength(1);
    expect(store.audits.some((a) => a.action === 'SHIFT_DELETE')).toBe(true);
  });
});
