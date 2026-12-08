import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Customer, InventoryItem, Sale } from '../src/lib/db/types';

const { store, pushSaleSpy, pushStockSpy } = vi.hoisted(() => ({
  store: {
    sales: new Map<number, Sale>(),
    customers: new Map<string, Customer>(),
    inventory: new Map<string, InventoryItem>(),
    deliveries: new Map<number, Record<string, unknown>>(),
    auditLogs: [] as Record<string, unknown>[],
    settings: new Map<string, unknown>(),
  },
  pushSaleSpy: vi.fn(),
  pushStockSpy: vi.fn(),
}));

vi.mock('../src/lib/db', () => ({
  db: {
    sales: {
      get: async (id: number) => store.sales.get(id),
      add: async (row: Sale) => {
        const id = row.id ?? (store.sales.size ? Math.max(...store.sales.keys()) + 1 : 1);
        store.sales.set(id, { ...row, id });
        return id;
      },
      update: async (id: number, patch: Partial<Sale>) => {
        const cur = store.sales.get(id);
        if (!cur) return 0;
        store.sales.set(id, { ...cur, ...patch });
        return 1;
      },
      delete: async () => {
        throw new Error('db.sales.delete must never be called!');
      },
      toArray: async () => [...store.sales.values()],
    },
    customers: {
      get: async (id: string) => store.customers.get(id),
      put: async (row: Customer) => {
        store.customers.set(row.id, { ...row });
        return row.id;
      },
      delete: async () => {
        throw new Error('db.customers.delete must never be called!');
      },
      toArray: async () => [...store.customers.values()],
    },
    inventory: {
      get: async (id: string) => store.inventory.get(id),
      update: async (id: string, patch: Partial<InventoryItem>) => {
        const cur = store.inventory.get(id);
        if (cur) store.inventory.set(id, { ...cur, ...patch });
        return cur ? 1 : 0;
      },
      toArray: async () => [...store.inventory.values()],
    },
    recipes: {
      toArray: async () => [],
      where: () => ({ equals: () => ({ toArray: async () => [] }) }),
    },
    menu: { toArray: async () => [] },
    categories: { toArray: async () => [] },
    expenses: { toArray: async () => [] },
    deliveries: {
      add: async (row: Record<string, unknown>) => {
        const id = store.deliveries.size + 1;
        store.deliveries.set(id, { ...row, id });
        return id;
      },
      where: (field: string) => ({
        equals: (val: unknown) => ({
          delete: async () => {
            for (const [k, v] of store.deliveries.entries()) {
              if (v[field] === val) store.deliveries.delete(k);
            }
          },
        }),
      }),
    },
    auditLogs: {
      add: async (row: Record<string, unknown>) => {
        store.auditLogs.push(row);
        return store.auditLogs.length;
      },
    },
    settings: {
      get: async (key: string) => (store.settings.has(key) ? { key, value: store.settings.get(key) } : undefined),
      put: async ({ key, value }: { key: string; value: unknown }) => {
        store.settings.set(key, value);
      },
    },
    transaction: async (...args: unknown[]) => {
      const fn = args[args.length - 1] as () => Promise<unknown>;
      return fn();
    },
  },
}));

vi.mock('../src/lib/sync', () => ({
  pushSale: pushSaleSpy,
  pushStock: pushStockSpy,
  pushInventory: vi.fn(),
  pushCustomer: vi.fn(),
}));

import {
  canonicalPhoneDigits,
  getSaleOrderNumber,
  phonesMatchQuery,
  searchSales,
} from '../src/lib/orderSearch';
import { getPeriodSummary, getPnl } from '../src/lib/analytics';
import { refundableTotal } from '../src/lib/refunds';
import { recordSale, reopenSale, voidSales } from '../src/lib/sales';
import { buildShiftReport } from '../src/lib/shift';

function sampleSale(overrides: Partial<Sale> = {}): Sale {
  return {
    id: 1,
    timestamp: '2026-12-08T10:00:00.000Z',
    orderType: 'DELIVERY',
    serverUser: 'cashier',
    items: [{ id: 'm1', menuItemId: 'm1', name: 'Zinger Burger', price: 650, qty: 2 }],
    subtotal: 1300,
    discountPercent: 0,
    discountAmount: 0,
    deliveryCharge: 0,
    packingCharge: 0,
    taxPercent: 0,
    taxAmount: 0,
    otherCharge: 0,
    total: 1300,
    payments: [{ method: 'Cash', amount: 1300 }],
    totalReceived: 1300,
    totalChange: 0,
    deliveryInfo: { name: 'Ahsan Sab', phone: '0309 2612601', address: 'Phase 5' },
    ...overrides,
  };
}

describe('All-time Order & Customer Search + Non-Destructive Archival (Slice 42)', () => {
  beforeEach(() => {
    store.sales.clear();
    store.customers.clear();
    store.inventory.clear();
    store.deliveries.clear();
    store.auditLogs = [];
    store.settings.clear();
    pushSaleSpy.mockReset();
    pushStockSpy.mockReset();
    store.settings.set('shiftStartTime', '2026-12-08T00:00:00.000Z');
  });

  it('matches Pakistani local, spaced, dashed, +92, and 0092 customer phone formats canonically', () => {
    expect(canonicalPhoneDigits('03092612601')).toBe('3092612601');
    expect(canonicalPhoneDigits('0309-2612601')).toBe('3092612601');
    expect(canonicalPhoneDigits('+92 309 261 2601')).toBe('3092612601');
    expect(canonicalPhoneDigits('00923092612601')).toBe('3092612601');

    expect(phonesMatchQuery('03092612601', '+92 309 2612601')).toBe(true);
    expect(phonesMatchQuery('+92-309-2612601', '0309 2612601')).toBe(true);
    expect(phonesMatchQuery('03092612601', '2612601')).toBe(true);
    expect(phonesMatchQuery('03092612601', '0309')).toBe(true);
    expect(phonesMatchQuery('03092612601', '03119998877')).toBe(false);
  });

  it('finds arbitrarily old and cross-device orders by #HBR-N, localId, or customer phone', () => {
    const veryOldCrossDevice = sampleSale({
      id: 7,
      localId: 104,
      orderNumber: 'HBR-104',
      shiftId: 'SHIFT_2024_01',
      timestamp: '2024-03-15T14:00:00.000Z',
      deliveryInfo: { name: 'Old VIP', phone: '+92 309 2612601', address: 'Lahore' },
    });
    const newerDifferentOrder = sampleSale({
      id: 1042,
      localId: 1042,
      orderNumber: 'HBR-1042',
      timestamp: '2026-12-08T11:00:00.000Z',
      deliveryInfo: { name: 'Other', phone: '03211112222', address: 'DHA' },
    });
    const allSales = [newerDifferentOrder, veryOldCrossDevice];

    expect(getSaleOrderNumber(veryOldCrossDevice)).toBe('HBR-104');
    // Searching "104" / "#HBR-104" / "Bill #HBR-104" ranks exact HBR-104 above partial HBR-1042
    expect(searchSales(allSales, '104', 'order').map((s) => s.orderNumber)).toEqual(['HBR-104', 'HBR-1042']);
    expect(searchSales(allSales, 'Bill #HBR-104', 'order')[0]?.shiftId).toBe('SHIFT_2024_01');
    expect(searchSales(allSales, '0309-2612601', 'phone')).toHaveLength(1);
    expect(searchSales(allSales, '0309-2612601', 'phone')[0]?.orderNumber).toBe('HBR-104');
  });

  it('stamps orderNumber at checkout and archives voided/reopened orders without deleting sales or customers', async () => {
    const saleId1 = await recordSale({
      items: [{ id: 'm1', menuItemId: 'm1', name: 'Burger', price: 500, qty: 1 }],
      orderType: 'DELIVERY',
      serverUser: 'cashier',
      subtotal: 500,
      discountPercent: 0,
      discountAmount: 0,
      deliveryCharge: 0,
      packingCharge: 0,
      taxPercent: 0,
      taxAmount: 0,
      otherCharge: 0,
      total: 500,
      payments: [{ method: 'Cash', amount: 500 }],
      deliveryInfo: { name: 'Ahsan Sab', phone: '0309 2612601', address: 'Phase 5' },
    });
    const saleId2 = await recordSale({
      items: [{ id: 'm2', menuItemId: 'm2', name: 'Fries', price: 300, qty: 1 }],
      orderType: 'TAKEAWAY',
      serverUser: 'cashier',
      subtotal: 300,
      discountPercent: 0,
      discountAmount: 0,
      deliveryCharge: 0,
      packingCharge: 0,
      taxPercent: 0,
      taxAmount: 0,
      otherCharge: 0,
      total: 300,
      payments: [{ method: 'Cash', amount: 300 }],
      customer: { name: 'Ahsan Sab', phone: '03092612601' },
    });

    expect(store.sales.get(saleId1)?.orderNumber).toBe(`HBR-${saleId1}`);
    expect(store.customers.get('03092612601')?.totalOrders).toBe(2);

    // Soft-void sale #1 and reopen sale #2 — NEITHER deletes the sale or the customer
    await voidSales([saleId1], 'owner', true);
    await reopenSale(store.sales.get(saleId2)!, 'owner');

    expect(store.sales.get(saleId1)?.voided).toBe(true);
    expect(store.sales.get(saleId1)?.voidReason).toBe('VOIDED');
    expect(store.sales.get(saleId2)?.voided).toBe(true);
    expect(store.sales.get(saleId2)?.voidReason).toBe('REPLACED_BY_EDIT');
    expect(store.customers.get('03092612601')).toBeDefined();
    expect(store.customers.get('03092612601')?.totalOrders).toBe(0);
    expect(refundableTotal(store.sales.get(saleId1)!)).toBe(0);

    // Active reports exclude voided orders while search still locates both forever
    const shiftReport = await buildShiftReport();
    const summary = await getPeriodSummary();
    const pnl = await getPnl('2026-01-01', '2026-12-31');
    expect(shiftReport.totalSales).toBe(0);
    expect(shiftReport.orderCount).toBe(0);
    expect(summary.totalOverallSales).toBe(0);
    expect(pnl.sales).toBe(0);

    const foundByOrder = searchSales([...store.sales.values()], `HBR-${saleId1}`, 'order');
    expect(foundByOrder).toHaveLength(1);
    expect(foundByOrder[0]?.voided).toBe(true);
    const foundByPhone = searchSales([...store.sales.values()], '+92 309 2612601', 'phone');
    expect(foundByPhone).toHaveLength(2);
  });
});
