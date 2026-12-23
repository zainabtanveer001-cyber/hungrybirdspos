import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Delivery, OnlineOrder, Sale } from '../src/lib/db/types';

interface TestStore {
  deliveries: Map<number, Delivery>;
  sales: Map<number, Sale>;
  onlineOrders: Map<number, OnlineOrder>;
  inventory: Map<string, any>;
  customers: Map<string, any>;
  recipes: any[];
  auditLogs: any[];
}

const { store, pushOrderSpy, pushSaleSpy, pushStockSpy, deleteSaleSpy } = vi.hoisted(() => ({
  store: {
    deliveries: new Map<number, Delivery>(),
    sales: new Map<number, Sale>(),
    onlineOrders: new Map<number, OnlineOrder>(),
    inventory: new Map<string, any>(),
    customers: new Map<string, any>(),
    recipes: [],
    auditLogs: [],
  } as TestStore,
  pushOrderSpy: vi.fn(),
  pushSaleSpy: vi.fn(),
  pushStockSpy: vi.fn(),
  deleteSaleSpy: vi.fn(),
}));

function makeAutoTable<T extends { id?: number }>(mapGetter: () => Map<number, T>) {
  return {
    get: async (id: number) => mapGetter().get(id),
    toArray: async () => [...mapGetter().values()],
    add: async (row: T) => {
      const keys = [...mapGetter().keys()];
      const id = row.id ?? (keys.length ? Math.max(...keys) + 1 : 1);
      mapGetter().set(id, { ...row, id });
      return id;
    },
    put: async (row: T) => {
      if (row.id === undefined) {
        const keys = [...mapGetter().keys()];
        const id = keys.length ? Math.max(...keys) + 1 : 1;
        mapGetter().set(id, { ...row, id });
        return id;
      }
      mapGetter().set(row.id, { ...row });
      return row.id;
    },
    update: async (id: number, patch: Partial<T>) => {
      const cur = mapGetter().get(id);
      if (!cur) return 0;
      mapGetter().set(id, { ...cur, ...patch });
      return 1;
    },
    delete: async (id: number) => {
      mapGetter().delete(id);
    },
    where: (field: string) => ({
      equals: (value: any) => ({
        first: async () => [...mapGetter().values()].find((r: any) => r[field] === value),
        delete: async () => {
          for (const [k, r] of mapGetter().entries()) {
            if ((r as any)[field] === value) mapGetter().delete(k);
          }
        },
      }),
    }),
  };
}

vi.mock('../src/lib/db', () => ({
  db: {
    deliveries: makeAutoTable(() => store.deliveries),
    sales: makeAutoTable(() => store.sales),
    onlineOrders: makeAutoTable(() => store.onlineOrders),
    inventory: {
      get: async (id: string) => store.inventory.get(id),
      update: async (id: string, patch: any) => {
        const cur = store.inventory.get(id);
        if (cur) store.inventory.set(id, { ...cur, ...patch });
      },
    },
    customers: {
      get: async (phone: string) => store.customers.get(phone),
      put: async (row: any) => store.customers.set(row.id, { ...row }),
    },
    recipes: {
      where: () => ({
        equals: (menuItemId: string) => ({
          toArray: async () => store.recipes.filter((r) => r.menuItemId === menuItemId),
        }),
      }),
    },
    menu: { toArray: async () => [] },
    categories: { toArray: async () => [] },
    auditLogs: {
      add: async (row: any) => {
        store.auditLogs.push(row);
        return store.auditLogs.length;
      },
    },
    transaction: async (...args: unknown[]) => {
      const fn = args[args.length - 1] as () => Promise<unknown>;
      return fn();
    },
  },
}));

vi.mock('../src/lib/sync', () => ({
  pushOrder: pushOrderSpy,
  pushSale: pushSaleSpy,
  pushStock: pushStockSpy,
  deleteSale: deleteSaleSpy,
  isSyncEnabled: vi.fn(() => false),
  pushShiftCloseSync: vi.fn(async () => false),
  pushShiftSettingsSync: vi.fn(async () => false),
  syncShiftState: vi.fn(async () => ({ synced: false })),
}));

import { recordSale } from '../src/lib/sales';
import {
  buildDeliveryItemPreview,
  buildGoogleMapsSearchUrl,
  buildTelHref,
  cancelDelivery,
  completeDelivery,
  computeDeliveryTiming,
  deleteCompletedDelivery,
  enrichDeliveries,
  extractRecentRiders,
  filterDeliveries,
  findLinkedOnlineOrder,
  findLinkedSale,
  parseEtaMinutes,
  refreshDeliveryTimings,
  resolveDeliveryOrderTotal,
  resolveDeliveryPaymentInfo,
  startDelivery,
  summarizeDeliveries,
  syncDeliveryFromOnlineOrder,
  toggleDeliveryCodCollected,
  updateDeliveryDetails,
} from '../src/lib/deliveries';

function makeSale(overrides: Partial<Sale> = {}): Sale {
  return {
    id: 1,
    timestamp: '2026-11-29T10:00:00.000Z',
    orderType: 'DELIVERY',
    serverUser: 'cashier',
    items: [{ id: 'm1', menuItemId: 'm1', name: 'Grilled Fish', price: 2000, qty: 1 }],
    subtotal: 2000,
    discountPercent: 0,
    discountAmount: 0,
    deliveryCharge: 150,
    packingCharge: 0,
    taxPercent: 0,
    taxAmount: 0,
    otherCharge: 0,
    total: 2150,
    payments: [{ method: 'Cash', amount: 2150 }],
    totalReceived: 2150,
    totalChange: 0,
    deliveryInfo: { name: 'Ali', phone: '03001234567', address: 'House 5, DHA' },
    ...overrides,
  };
}

function makeOnlineOrder(overrides: Partial<OnlineOrder> = {}): OnlineOrder {
  return {
    id: 10,
    cloudId: 'CLOUD_ORD_10',
    createdAt: '2026-11-29T09:50:00.000Z',
    customer: { name: 'Ali', phone: '03001234567', address: 'House 5, DHA' },
    orderType: 'DELIVERY',
    items: [{ id: 'm1', menuItemId: 'm1', name: 'Grilled Fish', price: 2000, qty: 1 }],
    deliveryCharge: 150,
    total: 2150,
    status: 'PREPARING',
    saleId: 1,
    ...overrides,
  };
}

describe('deliveries lifecycle, order totals & customer website sync', () => {
  beforeEach(() => {
    store.deliveries.clear();
    store.sales.clear();
    store.onlineOrders.clear();
    store.inventory.clear();
    store.customers.clear();
    store.recipes.length = 0;
    store.auditLogs.length = 0;
    pushOrderSpy.mockReset();
    pushSaleSpy.mockReset();
    pushStockSpy.mockReset();
    deleteSaleSpy.mockReset();
  });

  it('persists orderTotal, onlineOrderId, and onlineOrderCloudId on created delivery rows', async () => {
    const saleId = await recordSale({
      items: [{ id: 'm1', menuItemId: 'm1', name: 'Zinger', price: 650, qty: 2 }],
      orderType: 'DELIVERY',
      serverUser: 'cashier',
      subtotal: 1300,
      discountPercent: 0,
      discountAmount: 0,
      deliveryCharge: 150,
      packingCharge: 0,
      taxPercent: 0,
      taxAmount: 0,
      otherCharge: 0,
      total: 1450,
      payments: [{ method: 'Cash', amount: 1450 }],
      customer: { name: 'Sara', phone: '03009998877', address: 'Block C' },
      deliveryInfo: { name: 'Sara', phone: '03009998877', address: 'Block C' },
      onlineOrderId: 'WEB_99',
      onlineOrderLocalId: 7,
    });

    const delivery = store.deliveries.get(1)!;
    expect(delivery).toMatchObject({
      saleId,
      orderTotal: 1450,
      onlineOrderId: 7,
      onlineOrderCloudId: 'WEB_99',
      deliveryCharge: 150,
      status: 'PENDING',
    });
    expect(store.sales.get(saleId)).not.toHaveProperty('onlineOrderLocalId');
  });

  it('resolves order totals across stored delivery.orderTotal, same-device/cross-device sale, and onlineOrder', () => {
    const direct: Delivery = {
      id: 1,
      customerName: 'A',
      customerPhone: '0300',
      customerAddress: 'Addr',
      deliveryCharge: 100,
      orderTotal: 1900,
      status: 'PENDING',
      createdAt: '2026-11-29T10:00:00.000Z',
    };
    expect(resolveDeliveryOrderTotal(direct, makeSale({ total: 2150 }), makeOnlineOrder({ total: 2200 }))).toBe(1900);

    const legacyFromSale: Delivery = { ...direct, orderTotal: undefined };
    expect(resolveDeliveryOrderTotal(legacyFromSale, makeSale({ total: 2150 }), makeOnlineOrder({ total: 2200 }))).toBe(2150);

    const fallbackOnlineOnly: Delivery = { ...direct, orderTotal: undefined };
    expect(resolveDeliveryOrderTotal(fallbackOnlineOnly, undefined, makeOnlineOrder({ total: 2200 }))).toBe(2200);

    expect(resolveDeliveryOrderTotal(fallbackOnlineOnly, undefined, undefined)).toBeNull();
  });

  it('startDelivery updates delivery + sale and pushes OUT_FOR_DELIVERY for linked online orders', async () => {
    const sale = makeSale({ id: 5, onlineOrderId: 'CLOUD_ORD_10', total: 2450 });
    store.sales.set(5, sale);
    store.onlineOrders.set(10, makeOnlineOrder({ id: 10, cloudId: 'CLOUD_ORD_10', saleId: 5, total: 2450 }));
    store.deliveries.set(1, {
      id: 1,
      saleId: 5,
      orderTotal: 2450,
      onlineOrderId: 10,
      onlineOrderCloudId: 'CLOUD_ORD_10',
      customerName: 'Ali',
      customerPhone: '03001234567',
      customerAddress: 'House 5, DHA',
      deliveryCharge: 150,
      status: 'PENDING',
      createdAt: sale.timestamp,
    });

    const result = await startDelivery(store.deliveries.get(1)!, {
      rider: 'Bilal',
      eta: '25 mins',
      username: 'manager1',
    });

    expect(result).toEqual({ orderTotal: 2450, onlineOrderUpdated: true });
    expect(store.deliveries.get(1)).toMatchObject({
      status: 'ACTIVE',
      assignedTo: 'Bilal',
      riderName: 'Bilal',
      eta: '25 mins',
    });
    expect(store.sales.get(5)?.deliveryStatus).toBe('ACTIVE');
    expect(store.onlineOrders.get(10)).toMatchObject({
      status: 'OUT_FOR_DELIVERY',
      riderName: 'Bilal',
      eta: '25 mins',
    });
    expect(store.onlineOrders.get(10)?.dispatchedAt).toBeTruthy();
    expect(pushOrderSpy).toHaveBeenCalledTimes(1);
    expect(pushOrderSpy.mock.calls[0][0]).toMatchObject({
      cloudId: 'CLOUD_ORD_10',
      status: 'OUT_FOR_DELIVERY',
      riderName: 'Bilal',
      eta: '25 mins',
    });
  });

  it('startDelivery resolves legacy deliveries missing onlineOrderCloudId & orderTotal via saleId links', async () => {
    const sale = makeSale({ id: 12, onlineOrderId: null, total: 1850 });
    store.sales.set(12, sale);
    store.onlineOrders.set(22, makeOnlineOrder({ id: 22, cloudId: 'LEGACY_CLOUD_22', saleId: 12, total: 1850 }));
    store.deliveries.set(3, {
      id: 3,
      saleId: 12,
      customerName: 'Ali',
      customerPhone: '03001234567',
      customerAddress: 'Street 2',
      deliveryCharge: 100,
      status: 'PENDING',
      createdAt: sale.timestamp,
    });

    const result = await startDelivery(store.deliveries.get(3)!, {
      rider: 'Usman',
      username: 'cashier',
    });

    expect(result).toEqual({ orderTotal: 1850, onlineOrderUpdated: true });
    expect(store.deliveries.get(3)).toMatchObject({
      status: 'ACTIVE',
      orderTotal: 1850,
      onlineOrderId: 22,
      onlineOrderCloudId: 'LEGACY_CLOUD_22',
    });
    expect(pushOrderSpy).toHaveBeenCalledWith(
      expect.objectContaining({ cloudId: 'LEGACY_CLOUD_22', status: 'OUT_FOR_DELIVERY', riderName: 'Usman' }),
    );
  });

  it('startDelivery pushes OUT_FOR_DELIVERY directly when only onlineOrderCloudId exists', async () => {
    const sale = makeSale({ id: 8, onlineOrderId: 'CLOUD_ONLY_8', total: 1600 });
    store.sales.set(8, sale);
    store.deliveries.set(4, {
      id: 4,
      saleId: 8,
      customerName: 'Zara',
      customerPhone: '03112223344',
      customerAddress: 'Gulberg',
      deliveryCharge: 150,
      status: 'PENDING',
      createdAt: sale.timestamp,
    });

    const result = await startDelivery(store.deliveries.get(4)!, {
      rider: 'Hamza',
      eta: '15 mins',
      username: 'owner',
    });

    expect(result).toEqual({ orderTotal: 1600, onlineOrderUpdated: true });
    expect(pushOrderSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        cloudId: 'CLOUD_ONLY_8',
        status: 'OUT_FOR_DELIVERY',
        riderName: 'Hamza',
        eta: '15 mins',
      }),
    );
    expect(store.auditLogs[0]?.action).toBe('ONLINE_ORDER_OUT_FOR_DELIVERY');
  });

  it('completeDelivery transitions delivery, sale, and linked onlineOrder to COMPLETED and pushes to website', async () => {
    const sale = makeSale({ id: 5, onlineOrderId: 'CLOUD_ORD_10', total: 2450 });
    store.sales.set(5, sale);
    store.onlineOrders.set(
      10,
      makeOnlineOrder({ id: 10, cloudId: 'CLOUD_ORD_10', saleId: 5, status: 'OUT_FOR_DELIVERY' }),
    );
    store.deliveries.set(1, {
      id: 1,
      saleId: 5,
      orderTotal: 2450,
      onlineOrderId: 10,
      onlineOrderCloudId: 'CLOUD_ORD_10',
      customerName: 'Ali',
      customerPhone: '03001234567',
      customerAddress: 'House 5, DHA',
      deliveryCharge: 150,
      status: 'ACTIVE',
      createdAt: sale.timestamp,
    });

    const result = await completeDelivery(store.deliveries.get(1)!, 'manager1');

    expect(result).toEqual({ orderTotal: 2450, onlineOrderUpdated: true });
    expect(store.deliveries.get(1)?.status).toBe('COMPLETED');
    expect(store.deliveries.get(1)?.completedAt).toBeTruthy();
    expect(store.sales.get(5)?.deliveryStatus).toBe('DELIVERED');
    expect(store.onlineOrders.get(10)?.status).toBe('COMPLETED');
    expect(store.onlineOrders.get(10)?.completedAt).toBeTruthy();
    expect(pushOrderSpy).toHaveBeenCalledWith(
      expect.objectContaining({ cloudId: 'CLOUD_ORD_10', status: 'COMPLETED' }),
    );
  });

  it('syncDeliveryFromOnlineOrder advances PENDING -> ACTIVE on OUT_FOR_DELIVERY and ACTIVE -> COMPLETED', async () => {
    const sale = makeSale({ id: 30, onlineOrderId: 'CLOUD_30', total: 1200 });
    store.sales.set(30, sale);
    store.deliveries.set(2, {
      id: 2,
      saleId: 30,
      orderTotal: 1200,
      onlineOrderId: 40,
      onlineOrderCloudId: 'CLOUD_30',
      customerName: 'Ali',
      customerPhone: '03001234567',
      customerAddress: 'Phase 6',
      deliveryCharge: 100,
      status: 'PENDING',
      createdAt: sale.timestamp,
    });
    const order = makeOnlineOrder({ id: 40, cloudId: 'CLOUD_30', saleId: 30, status: 'PREPARING' });

    await syncDeliveryFromOnlineOrder(order, 'OUT_FOR_DELIVERY');
    expect(store.deliveries.get(2)?.status).toBe('ACTIVE');
    expect(store.sales.get(30)?.deliveryStatus).toBe('ACTIVE');

    await syncDeliveryFromOnlineOrder(order, 'COMPLETED');
    expect(store.deliveries.get(2)?.status).toBe('COMPLETED');
    expect(store.sales.get(30)?.deliveryStatus).toBe('DELIVERED');
  });

  it('cancelDelivery marks sale CANCELLED and removes the pending delivery', async () => {
    const sale = makeSale({ id: 9, total: 900 });
    store.sales.set(9, sale);
    store.deliveries.set(6, {
      id: 6,
      saleId: 9,
      orderTotal: 900,
      customerName: 'Test',
      customerPhone: '03001234567',
      customerAddress: 'Street 1',
      deliveryCharge: 0,
      status: 'PENDING',
      createdAt: sale.timestamp,
    });

    await cancelDelivery(store.deliveries.get(6)!);
    expect(store.deliveries.has(6)).toBe(false);
    expect(store.sales.get(9)?.deliveryStatus).toBe('CANCELLED');
  });

  it('resolves COD, split-tender COD minus cash refunds, prepaid, and collected states', () => {
    const baseDelivery: Delivery = {
      id: 20,
      saleId: 20,
      orderTotal: 2500,
      customerName: 'Usman',
      customerPhone: '03001234567',
      customerAddress: 'Johar Town',
      deliveryCharge: 100,
      status: 'ACTIVE',
      createdAt: '2026-12-22T12:00:00.000Z',
    };

    const cashSale = makeSale({ id: 20, total: 2500, payments: [{ method: 'Cash', amount: 2500 }] });
    const cashCod = resolveDeliveryPaymentInfo(baseDelivery, cashSale);
    expect(cashCod.modeLabel).toBe('Cash');
    expect(cashCod.isPrepaid).toBe(false);
    expect(cashCod.hasCod).toBe(true);
    expect(cashCod.codAmount).toBe(2500);
    expect(cashCod.codPending).toBe(true);

    const splitSale = makeSale({
      id: 21,
      total: 2500,
      refundedAmount: 300,
      refunds: [{ id: 'r1', timestamp: '2026-12-22T12:10:00.000Z', amount: 300, reason: 'Item out', user: 'owner', method: 'Cash' }],
      payments: [
        { method: 'Cash', amount: 1500 },
        { method: 'Online', amount: 1000 },
      ],
    });
    const splitCod = resolveDeliveryPaymentInfo(baseDelivery, splitSale);
    expect(splitCod.modeLabel).toBe('Split');
    expect(splitCod.codAmount).toBe(1200);
    expect(splitCod.isPrepaid).toBe(false);
    expect(splitCod.codPending).toBe(true);

    const prepaidSale = makeSale({ id: 22, total: 2500, payments: [{ method: 'Online', amount: 2500 }] });
    const prepaid = resolveDeliveryPaymentInfo(baseDelivery, prepaidSale);
    expect(prepaid.modeLabel).toBe('Online');
    expect(prepaid.isPrepaid).toBe(true);
    expect(prepaid.hasCod).toBe(false);
    expect(prepaid.codPending).toBe(false);

    const collected = resolveDeliveryPaymentInfo({ ...baseDelivery, codCollected: true }, cashSale);
    expect(collected.codCollected).toBe(true);
    expect(collected.codPending).toBe(false);
  });

  it('computes live elapsed time, amber/red overdue thresholds, ETA overrun, and completed duration', () => {
    const baseMs = Date.parse('2026-12-22T12:00:00.000Z');
    const pendingFresh: Delivery = {
      id: 1,
      customerName: 'A',
      customerPhone: '03001234567',
      customerAddress: 'Addr',
      deliveryCharge: 0,
      status: 'PENDING',
      createdAt: '2026-12-22T12:00:00.000Z',
    };

    expect(parseEtaMinutes('25 mins')).toBe(25);
    expect(parseEtaMinutes('30m')).toBe(30);
    expect(parseEtaMinutes('soon')).toBeNull();

    expect(computeDeliveryTiming(pendingFresh, baseMs + 15 * 60_000).urgency).toBe('ok');
    expect(computeDeliveryTiming(pendingFresh, baseMs + 22 * 60_000).urgency).toBe('amber');
    expect(computeDeliveryTiming(pendingFresh, baseMs + 48 * 60_000).urgency).toBe('red');

    const activeEtaOverrun: Delivery = {
      ...pendingFresh,
      status: 'ACTIVE',
      pickedAt: '2026-12-22T12:05:00.000Z',
      eta: '20 mins',
    };
    const etaTiming = computeDeliveryTiming(activeEtaOverrun, baseMs + 30 * 60_000);
    expect(etaTiming.etaExceeded).toBe(true);
    expect(etaTiming.urgency).toBe('red');

    const completed: Delivery = {
      ...pendingFresh,
      status: 'COMPLETED',
      pickedAt: '2026-12-22T12:05:00.000Z',
      completedAt: '2026-12-22T12:35:00.000Z',
    };
    const doneTiming = computeDeliveryTiming(completed, baseMs + 120 * 60_000);
    expect(doneTiming.elapsedMinutes).toBe(35);
    expect(doneTiming.elapsedLabel).toBe('35m');
    expect(doneTiming.urgency).toBe('ok');
  });

  it('builds top-3 item previews, quick links, recent riders, filters, and KPI summaries', () => {
    const sale = makeSale({
      id: 77,
      total: 3200,
      deliveryCharge: 150,
      items: [
        { id: '1', menuItemId: '1', name: 'Zinger Burger', price: 600, qty: 2 },
        { id: '2', menuItemId: '2', name: 'Grilled Fish', price: 1800, qty: 1, weightKg: 1.5, unitRate: 1200 },
        { id: '3', menuItemId: '3', name: 'BBQ Deal 1', price: 700, qty: 1, isDeal: true },
        { id: '4', menuItemId: '4', name: 'Pepsi 1.5L', price: 250, qty: 1 },
      ],
      payments: [{ method: 'Cash', amount: 3200 }],
    });
    const preview = buildDeliveryItemPreview(sale);
    expect(preview.totalItems).toBe(4);
    expect(preview.previewLabels).toEqual(['2× Zinger Burger', '1.5kg Grilled Fish', '1× BBQ Deal 1']);
    expect(preview.remainingCount).toBe(1);

    expect(buildTelHref('0300 123-4567')).toBe('tel:03001234567');
    expect(buildTelHref('123')).toBeNull();
    expect(buildGoogleMapsSearchUrl('DHA Phase 5')).toBe(
      'https://www.google.com/maps/search/?api=1&query=DHA%20Phase%205',
    );

    const d1: Delivery = {
      id: 1,
      saleId: 77,
      orderTotal: 3200,
      customerName: 'Bilal',
      customerPhone: '0300-1234567',
      customerAddress: 'DHA Phase 5',
      deliveryCharge: 150,
      assignedTo: 'Kamran',
      status: 'ACTIVE',
      createdAt: '2026-12-22T10:00:00.000Z',
    };
    const d2: Delivery = {
      id: 2,
      saleId: 78,
      orderTotal: 1500,
      customerName: 'Ayesha',
      customerPhone: '03219876543',
      customerAddress: 'Gulberg',
      deliveryCharge: 0,
      assignedTo: 'kamran',
      status: 'COMPLETED',
      codCollected: true,
      createdAt: '2026-12-21T10:00:00.000Z',
      completedAt: '2026-12-21T10:30:00.000Z',
    };
    expect(extractRecentRiders([d1, d2])).toEqual(['Kamran']);

    const nowMs = Date.parse('2026-12-22T10:30:00.000Z');
    const enriched = enrichDeliveries([d1, d2], [sale], [], nowMs);
    const stats = summarizeDeliveries(enriched);
    expect(stats.activeCount).toBe(1);
    expect(stats.completedCount).toBe(1);
    expect(stats.codPendingCount).toBe(1);
    expect(stats.codPendingAmount).toBe(3200);
    expect(stats.totalSales).toBe(4700);
    expect(stats.totalDeliveryCharges).toBe(150);

    expect(filterDeliveries(enriched, { query: '03001234567' }).map((r) => r.delivery.id)).toEqual([1]);
    expect(filterDeliveries(enriched, { query: 'zinger' }).map((r) => r.delivery.id)).toEqual([1]);
    expect(filterDeliveries(enriched, { timeFilter: 'today', nowMs }).map((r) => r.delivery.id)).toEqual([1]);
    expect(
      filterDeliveries(enriched, { timeFilter: 'shift', shiftStartIso: '2026-12-22T08:00:00.000Z', nowMs }).map(
        (r) => r.delivery.id,
      ),
    ).toEqual([1]);
    expect(filterDeliveries(enriched, { statusTab: 'COMPLETED' }).map((r) => r.delivery.id)).toEqual([2]);
  });

  it('supports updateDeliveryDetails, toggleDeliveryCodCollected, and OWNER-only deleteCompletedDelivery', async () => {
    const sale = makeSale({ id: 50, onlineOrderId: 'CLOUD_50', total: 1800 });
    store.sales.set(50, sale);
    store.customers.set('03001234567', { id: '03001234567', phone: '03001234567', name: 'Ali' });
    store.onlineOrders.set(
      50,
      makeOnlineOrder({ id: 50, cloudId: 'CLOUD_50', saleId: 50, status: 'OUT_FOR_DELIVERY' }),
    );
    store.deliveries.set(50, {
      id: 50,
      saleId: 50,
      orderTotal: 1800,
      onlineOrderId: 50,
      onlineOrderCloudId: 'CLOUD_50',
      customerName: 'Ali',
      customerPhone: '03001234567',
      customerAddress: 'Old Address',
      deliveryCharge: 100,
      assignedTo: 'Rider A',
      eta: '25 mins',
      status: 'ACTIVE',
      createdAt: sale.timestamp,
      pickedAt: sale.timestamp,
    });

    const editRes = await updateDeliveryDetails(store.deliveries.get(50)!, {
      riderName: 'Rider B',
      eta: '35 mins',
      customerAddress: 'New Block 4',
      deliveryNote: 'Call at gate',
      username: 'owner',
    });
    expect(editRes.onlineOrderUpdated).toBe(true);
    expect(store.deliveries.get(50)?.assignedTo).toBe('Rider B');
    expect(store.deliveries.get(50)?.eta).toBe('35 mins');
    expect(store.deliveries.get(50)?.customerAddress).toBe('New Block 4');
    expect(store.deliveries.get(50)?.deliveryNote).toBe('Call at gate');
    expect(store.onlineOrders.get(50)?.riderName).toBe('Rider B');
    expect(store.onlineOrders.get(50)?.eta).toBe('35 mins');
    expect(store.auditLogs.some((a) => a.action === 'DELIVERY_UPDATED')).toBe(true);

    await toggleDeliveryCodCollected(store.deliveries.get(50)!, true, 'owner');
    expect(store.deliveries.get(50)?.codCollected).toBe(true);
    expect(store.deliveries.get(50)?.codCollectedBy).toBe('owner');
    expect(store.auditLogs.some((a) => a.action === 'DELIVERY_COD_COLLECTED')).toBe(true);

    await toggleDeliveryCodCollected(store.deliveries.get(50)!, false, 'owner');
    expect(store.deliveries.get(50)?.codCollected).toBe(false);

    await expect(
      deleteCompletedDelivery(store.deliveries.get(50)!, 'manager1', 'MANAGER'),
    ).rejects.toThrow('Only the Owner');

    await deleteCompletedDelivery(store.deliveries.get(50)!, 'owner', 'OWNER');
    expect(store.deliveries.has(50)).toBe(false);
    // Sales & customers stay permanently untouched
    expect(store.sales.has(50)).toBe(true);
    expect(store.customers.has('03001234567')).toBe(true);
    expect(store.auditLogs.some((a) => a.action === 'DELIVERY_DELETED')).toBe(true);
  });

  it('matches linked sales/orders via O(D+S) map indices and preserves COMPLETED refs in refreshDeliveryTimings', () => {
    const baseMs = Date.parse('2026-12-22T12:00:00.000Z');
    const sales: Sale[] = [];
    const onlineOrders: OnlineOrder[] = [];
    const deliveries: Delivery[] = [];

    // Edge-case link fixtures matching every priority branch of findLinkedSale/findLinkedOnlineOrder
    const sCloud = makeSale({ id: 1, onlineOrderId: 'C_MATCH', total: 1100, timestamp: '2026-12-22T11:00:00.000Z' });
    const oCloud = makeOnlineOrder({ id: 1, cloudId: 'C_MATCH', saleId: 1, total: 1100 });
    const dCloud: Delivery = {
      id: 1,
      onlineOrderCloudId: 'C_MATCH',
      customerName: 'Cloud Cust',
      customerPhone: '03001110001',
      customerAddress: 'Addr 1',
      deliveryCharge: 100,
      status: 'PENDING',
      createdAt: '2026-12-22T11:00:00.000Z',
    };

    const sStamp = makeSale({ id: 2, localId: 20, total: 1200, timestamp: '2026-12-22T11:10:00.000Z' });
    const dStamp: Delivery = {
      id: 2,
      saleId: 20,
      customerName: 'Stamp Cust',
      customerPhone: '03001110002',
      customerAddress: 'Addr 2',
      deliveryCharge: 0,
      status: 'ACTIVE',
      createdAt: '2026-12-22T11:10:00.000Z',
    };

    const sLocalPhone = makeSale({
      id: 99,
      localId: 30,
      orderType: 'DELIVERY',
      total: 1300,
      timestamp: '2026-12-22T09:00:00.000Z',
      deliveryInfo: { name: 'Local Cust', phone: '03001110003', address: 'Addr 3' },
    });
    const oLocalPhone = makeOnlineOrder({
      id: 30,
      cloudId: 'C_30',
      saleId: 30,
      customer: { name: 'Local Cust', phone: '03001110003', address: 'Addr 3' },
    });
    const dLocalPhone: Delivery = {
      id: 3,
      saleId: 30,
      customerName: 'Local Cust',
      customerPhone: '03001110003',
      customerAddress: 'Addr 3',
      deliveryCharge: 50,
      status: 'COMPLETED',
      createdAt: '2026-12-22T09:05:00.000Z',
      completedAt: '2026-12-22T09:35:00.000Z',
    };

    sales.push(sCloud, sStamp, sLocalPhone);
    onlineOrders.push(oCloud, oLocalPhone);
    deliveries.push(dCloud, dStamp, dLocalPhone);

    // Populate scale dataset (300 deliveries x 1,000 sales)
    for (let i = 100; i < 1097; i += 1) {
      sales.push(makeSale({ id: i, localId: i, orderType: i % 2 === 0 ? 'DELIVERY' : 'DINE_IN', total: 500 + (i % 50) }));
    }
    for (let i = 100; i < 397; i += 1) {
      deliveries.push({
        id: i,
        saleId: i,
        orderTotal: 500 + (i % 50),
        customerName: `Customer ${i}`,
        customerPhone: `0300000${String(i).padStart(4, '0')}`,
        customerAddress: `Street ${i}`,
        deliveryCharge: 50,
        status: i % 3 === 0 ? 'ACTIVE' : 'COMPLETED',
        createdAt: '2026-12-22T10:00:00.000Z',
        completedAt: i % 3 === 0 ? undefined : '2026-12-22T10:25:00.000Z',
      });
    }

    const enriched = enrichDeliveries(deliveries, sales, onlineOrders, baseMs);
    expect(enriched).toHaveLength(300);

    // Exact parity with linear helpers on every priority branch
    for (const d of [dCloud, dStamp, dLocalPhone]) {
      const row = enriched.find((r) => r.delivery.id === d.id)!;
      const expectedSale = findLinkedSale(d, sales);
      const expectedOrder = findLinkedOnlineOrder(d, onlineOrders, expectedSale);
      expect(row.sale?.id).toBe(expectedSale?.id);
      expect(row.onlineOrder?.id).toBe(expectedOrder?.id);
      expect(row.searchText).toBeTruthy();
      expect(row.phoneDigits).toBe(d.customerPhone);
    }

    const refreshed = refreshDeliveryTimings(enriched, baseMs + 10 * 60_000);
    const pendingBefore = enriched[0];
    const pendingAfter = refreshed[0];
    const completedBefore = enriched[2];
    const completedAfter = refreshed[2];

    expect(pendingAfter).not.toBe(pendingBefore);
    expect(pendingAfter.timing.elapsedMinutes).toBe(pendingBefore.timing.elapsedMinutes + 10);
    expect(completedAfter).toBe(completedBefore);
  });
});
