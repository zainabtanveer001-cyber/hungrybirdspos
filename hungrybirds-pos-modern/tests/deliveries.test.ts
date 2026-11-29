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
}));

import { recordSale } from '../src/lib/sales';
import {
  cancelDelivery,
  completeDelivery,
  resolveDeliveryOrderTotal,
  startDelivery,
  syncDeliveryFromOnlineOrder,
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
});
