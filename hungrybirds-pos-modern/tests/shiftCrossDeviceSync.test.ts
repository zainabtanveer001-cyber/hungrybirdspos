import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeFields, decodeValue, encodeFields, mergeClosedShiftReports } from '../src/lib/syncMap';

interface DeviceStore {
  categories: Map<string, any>;
  menu: Map<string, any>;
  inventory: Map<string, any>;
  suppliers: Map<string, any>;
  customers: Map<string, any>;
  heldOrders: Map<number, any>;
  deliveries: Map<number, any>;
  expenses: Map<number, any>;
  staff: Map<number, any>;
  attendance: Map<number, any>;
  leaves: Map<number, any>;
  salaryPayments: Map<number, any>;
  advancePayments: Map<number, any>;
  stockIn: Map<number, any>;
  supplierPayments: Map<number, any>;
  auditLogs: Map<number, any>;
  recipes: any[];
  sales: Map<number, any>;
  onlineOrders: Map<number, any>;
  settings: Map<string, { key: string; value: any }>;
  users: Map<number, any>;
}

function createDeviceStore(): DeviceStore {
  return {
    categories: new Map(),
    menu: new Map(),
    inventory: new Map(),
    suppliers: new Map(),
    customers: new Map(),
    heldOrders: new Map(),
    deliveries: new Map(),
    expenses: new Map(),
    staff: new Map(),
    attendance: new Map(),
    leaves: new Map(),
    salaryPayments: new Map(),
    advancePayments: new Map(),
    stockIn: new Map(),
    supplierPayments: new Map(),
    auditLogs: new Map(),
    recipes: [],
    sales: new Map(),
    onlineOrders: new Map(),
    settings: new Map(),
    users: new Map(),
  };
}

let activeStore: DeviceStore = createDeviceStore();

function makeKeyedTable(getter: () => Map<any, any>, keyField = 'id') {
  return {
    get: async (id: any) => getter().get(id),
    put: async (row: any) => {
      getter().set(row[keyField], { ...row });
      return row[keyField];
    },
    add: async (row: any) => {
      const numericKeys = [...getter().keys()].filter((k): k is number => typeof k === 'number');
      const nextId = row.id ?? (numericKeys.length ? Math.max(...numericKeys) + 1 : 1);
      getter().set(nextId, { ...row, [keyField]: nextId });
      return nextId;
    },
    update: async (id: any, patch: any) => {
      const cur = getter().get(id);
      if (cur) getter().set(id, { ...cur, ...patch });
      return cur ? 1 : 0;
    },
    delete: async (id: any) => {
      getter().delete(id);
    },
    bulkAdd: async (rows: any[]) => {
      for (const row of rows) getter().set(row[keyField], { ...row });
    },
    count: async () => getter().size,
    toArray: async () => [...getter().values()],
    toCollection: () => ({
      primaryKeys: async () => [...getter().keys()],
    }),
  };
}

const mockDb = {
  categories: makeKeyedTable(() => activeStore.categories),
  menu: makeKeyedTable(() => activeStore.menu),
  inventory: makeKeyedTable(() => activeStore.inventory),
  suppliers: makeKeyedTable(() => activeStore.suppliers),
  customers: makeKeyedTable(() => activeStore.customers),
  heldOrders: makeKeyedTable(() => activeStore.heldOrders),
  deliveries: makeKeyedTable(() => activeStore.deliveries),
  expenses: makeKeyedTable(() => activeStore.expenses),
  staff: makeKeyedTable(() => activeStore.staff),
  attendance: makeKeyedTable(() => activeStore.attendance),
  leaves: makeKeyedTable(() => activeStore.leaves),
  salaryPayments: makeKeyedTable(() => activeStore.salaryPayments),
  advancePayments: makeKeyedTable(() => activeStore.advancePayments),
  stockIn: makeKeyedTable(() => activeStore.stockIn),
  supplierPayments: makeKeyedTable(() => activeStore.supplierPayments),
  auditLogs: makeKeyedTable(() => activeStore.auditLogs),
  settings: makeKeyedTable(() => activeStore.settings, 'key'),
  recipes: {
    toArray: async () => [...activeStore.recipes],
    where: () => ({
      equals: (menuItemId: string) => ({
        toArray: async () => activeStore.recipes.filter((r) => r.menuItemId === menuItemId),
        delete: async () => {
          activeStore.recipes = activeStore.recipes.filter((r) => r.menuItemId !== menuItemId);
        },
      }),
    }),
    add: async (row: any) => {
      activeStore.recipes.push(row);
    },
  },
  sales: {
    get: async (id: number) => activeStore.sales.get(id),
    add: async (row: any) => {
      const numericKeys = [...activeStore.sales.keys()];
      const id = row.id ?? (numericKeys.length ? Math.max(...numericKeys) + 1 : 1);
      activeStore.sales.set(id, { ...row, id });
      return id;
    },
    update: async (id: number, patch: any) => {
      const cur = activeStore.sales.get(id);
      if (cur) activeStore.sales.set(id, { ...cur, ...patch });
      return cur ? 1 : 0;
    },
    toArray: async () => [...activeStore.sales.values()],
    where: (field: string) => ({
      equals: (val: string) => ({
        first: async () => [...activeStore.sales.values()].find((s) => s[field] === val),
      }),
    }),
  },
  onlineOrders: {
    get: async (id: number) => activeStore.onlineOrders.get(id),
    toArray: async () => [...activeStore.onlineOrders.values()],
    where: () => ({
      equals: (cloudId: string) => ({
        first: async () => [...activeStore.onlineOrders.values()].find((o) => o.cloudId === cloudId),
      }),
    }),
  },
  users: makeKeyedTable(() => activeStore.users),
  transaction: async (...args: any[]) => {
    const fn = args[args.length - 1];
    return fn();
  },
};

vi.mock('../src/lib/db', () => ({ db: mockDb }));
vi.mock('../src/lib/config', () => ({
  configManager: {
    isConfigured: () => true,
    getConfig: async () => ({ projectId: 'test-proj', apiKey: 'test-key' }),
  },
}));

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(k: string) {
    return this.map.has(k) ? this.map.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, String(v));
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
}

interface CloudDoc {
  name: string;
  fields: Record<string, any>;
  updateTime: string;
}

const COLLECTION_NAMES = [
  'categories',
  'menu',
  'inventory',
  'suppliers',
  'customers',
  'heldOrders',
  'deliveries',
  'expenses',
  'staff',
  'attendance',
  'leaves',
  'salaryPayments',
  'advancePayments',
  'stockIn',
  'supplierPayments',
  'auditLogs',
  'tableOrders',
  'sales',
  'onlineOrders',
] as const;

function createMockCloud() {
  const collections: Record<string, Map<string, CloudDoc>> = {};
  for (const name of COLLECTION_NAMES) collections[name] = new Map();

  let tick = 1;
  let saleSeq = 1;
  let currentRole = 'OWNER';
  let writeDelayMs = 0;
  let failDeletesWith: number | null = null;
  const requests: Array<{ method: string; path: string }> = [];

  const nextTime = () => {
    const sec = tick++;
    const mins = Math.floor(sec / 60);
    const remSec = sec % 60;
    return `2026-12-18T10:${String(mins).padStart(2, '0')}:${String(remSec).padStart(2, '0')}Z`;
  };

  const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const urlStr = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    const parsed = new URL(urlStr);
    const marker = '/documents';
    const docIdx = parsed.pathname.indexOf(marker);
    const tail = docIdx >= 0 ? parsed.pathname.slice(docIdx + marker.length) : parsed.pathname;
    requests.push({ method, path: tail });

    if (writeDelayMs > 0 && (method === 'PATCH' || method === 'POST' || method === 'DELETE')) {
      await new Promise((resolve) => setTimeout(resolve, writeDelayMs));
    }

    if (tail === ':runQuery' && method === 'POST') {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const sq = body.structuredQuery ?? {};
      const colId = sq.from?.[0]?.collectionId;
      const store = collections[colId];
      if (!store) return new Response(JSON.stringify([{ readTime: nextTime() }]), { status: 200 });

      const filter = sq.where?.fieldFilter;
      let matching = [...store.values()];
      if (filter) {
        const fieldPath = filter.field?.fieldPath as string;
        const op = filter.op as string;
        if (op === 'GREATER_THAN_OR_EQUAL') {
          const floor = String(decodeValue(filter.value) ?? '');
          matching = matching.filter((d) => String(decodeValue(d.fields?.[fieldPath]) ?? '') >= floor);
        }
      }
      const rows = matching.length
        ? matching.map((document) => ({ document, readTime: nextTime() }))
        : [{ readTime: nextTime() }];
      return new Response(JSON.stringify(rows), { status: 200 });
    }

    const relPath = tail.startsWith('/') ? tail.slice(1) : tail;
    const [col, rawDocId] = relPath.split('/');
    const docId = rawDocId ? decodeURIComponent(rawDocId) : undefined;
    const store = collections[col];
    if (!store) return new Response('{}', { status: 404 });

    if (method === 'GET' && !docId) {
      return new Response(JSON.stringify({ documents: [...store.values()] }), { status: 200 });
    }
    if (method === 'GET' && docId) {
      const found = store.get(docId);
      return found ? new Response(JSON.stringify(found), { status: 200 }) : new Response('{}', { status: 404 });
    }
    if (method === 'POST' && !docId) {
      const newId = `CLOUD_${saleSeq++}`;
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const doc: CloudDoc = {
        name: `projects/test-proj/databases/(default)/documents/${col}/${newId}`,
        fields: body.fields ?? {},
        updateTime: nextTime(),
      };
      store.set(newId, doc);
      return new Response(JSON.stringify(doc), { status: 200 });
    }
    if (method === 'PATCH' && docId) {
      // Mirror firestore.rules: non-OWNER auditLogs UPDATE returns 403 if doc already exists.
      if (col === 'auditLogs' && store.has(docId) && currentRole !== 'OWNER') {
        return new Response(
          JSON.stringify({ error: { code: 403, message: 'Missing or insufficient permissions.' } }),
          { status: 403 },
        );
      }
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const masks = parsed.searchParams.getAll('updateMask.fieldPaths');
      let nextFields: Record<string, any> = body.fields ?? {};
      if (masks.length > 0) {
        nextFields = { ...(store.get(docId)?.fields ?? {}) };
        for (const maskPath of masks) {
          if (maskPath.includes('.')) {
            const [topKey, subKey] = maskPath.split('.');
            const subVal = body.fields?.[topKey]?.mapValue?.fields?.[subKey];
            if (subVal !== undefined) {
              const prevSub = nextFields[topKey]?.mapValue?.fields ?? {};
              nextFields[topKey] = { mapValue: { fields: { ...prevSub, [subKey]: subVal } } };
            }
          } else if (body.fields && maskPath in body.fields) {
            nextFields[maskPath] = body.fields[maskPath];
          }
        }
      }
      const doc: CloudDoc = {
        name: `projects/test-proj/databases/(default)/documents/${col}/${docId}`,
        fields: nextFields,
        updateTime: nextTime(),
      };
      store.set(docId, doc);
      return new Response(JSON.stringify(doc), { status: 200 });
    }
    if (method === 'DELETE' && docId) {
      if (failDeletesWith !== null) {
        return new Response(JSON.stringify({ error: { code: failDeletesWith } }), { status: failDeletesWith });
      }
      store.delete(docId);
      return new Response('{}', { status: 200 });
    }
    return new Response('{}', { status: 400 });
  });

  return {
    collections,
    fetchMock,
    requests,
    setRole(role: string) {
      currentRole = role;
    },
    setWriteDelay(ms: number) {
      writeDelayMs = ms;
    },
    setFailDeletes(status: number | null) {
      failDeletesWith = status;
    },
  };
}

let storage: MemoryStorage;
const loadedSyncModules: Array<typeof import('../src/lib/sync')> = [];

async function loadDeviceContext(store: DeviceStore, tokenActive = true) {
  activeStore = store;
  vi.resetModules();
  if (tokenActive) {
    storage.setItem(
      'hb.syncToken',
      JSON.stringify({ idToken: 'valid-token', refreshToken: 'refresh-token', expiresAt: Date.now() + 86_400_000 }),
    );
  } else {
    storage.removeItem('hb.syncToken');
  }
  const sync = await import('../src/lib/sync');
  const shift = await import('../src/lib/shift');
  const sales = await import('../src/lib/sales');
  const auth = await import('../src/lib/auth');
  const audit = await import('../src/lib/audit');
  loadedSyncModules.push(sync);
  return { sync, shift, sales, auth, audit };
}

describe('BUG-025 cross-device & cross-account shift summary and closing sync', () => {
  beforeEach(() => {
    vi.resetModules();
    activeStore = createDeviceStore();
    storage = new MemoryStorage();
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('navigator', { onLine: true });
  });

  afterEach(() => {
    for (const mod of loadedSyncModules) mod.stopSync();
    loadedSyncModules.length = 0;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('union-merges offline closedShiftReports by id without clobbering concurrent closes and prefers richer records', () => {
    const shiftA = {
      id: 'SHIFT_100',
      startedAt: '2026-12-17T09:00:00.000Z',
      closedAt: '2026-12-17T17:00:00.000Z',
      closedBy: 'cashier_a',
      totalSales: 5000,
      orderCount: 10,
    };
    const shiftBThin = {
      id: 'SHIFT_200',
      startedAt: '2026-12-17T17:00:00.000Z',
      closedAt: '2026-12-18T01:00:00.000Z',
      closedBy: 'cashier_b',
      totalSales: 8000,
      orderCount: 12,
    };
    const shiftBRich = {
      ...shiftBThin,
      openedBy: 'cashier_b',
      note: 'Handover verified',
      denominations: { '5000': 1, '1000': 3 },
      categorySales: [{ categoryId: 'c1', categoryName: 'Burgers', unitsSold: 8, grossRevenue: 8000, netRevenue: 8000, orderCount: 12, sharePercent: 100 }],
      netProfit: 3200,
      uniqueCustomerCount: 9,
    };

    const merged = mergeClosedShiftReports([shiftA, shiftBRich], [shiftBThin]);
    expect(merged.map((s) => s.id)).toEqual(['SHIFT_200', 'SHIFT_100']);
    expect((merged[0] as any).note).toBe('Handover verified');
    expect((merged[0] as any).categorySales).toHaveLength(1);
  });

  it('completes cashier closeShift + immediate logout cleanly and syncs exact state to Owner on Device B', async () => {
    const cloud = createMockCloud();
    cloud.setRole('CASHIER');
    cloud.setWriteDelay(15);
    vi.stubGlobal('fetch', cloud.fetchMock);

    // Device A: Cashier opens shift with float, makes 2 sales, closes shift, and clicks Logout immediately
    const deviceA = createDeviceStore();
    let ctxA = await loadDeviceContext(deviceA, true);
    await ctxA.sync.syncNow({ mode: 'full' });

    await ctxA.shift.setOpeningCash(3000, 'cashier_ali');
    const sale1Id = await ctxA.sales.recordSale({
      items: [{ id: 'm1', menuItemId: 'm1', name: 'Zinger', price: 650, qty: 2 }],
      orderType: 'DINE_IN',
      serverUser: 'cashier_ali',
      subtotal: 1300,
      discountPercent: 0,
      discountAmount: 0,
      deliveryCharge: 0,
      packingCharge: 0,
      taxPercent: 0,
      taxAmount: 0,
      otherCharge: 0,
      total: 1300,
      payments: [{ method: 'Cash', amount: 1300, cashGiven: 1500, change: 200 }],
    });
    const sale2Id = await ctxA.sales.recordSale({
      items: [{ id: 'm2', menuItemId: 'm2', name: 'Karahi', price: 1800, qty: 1 }],
      orderType: 'TAKEAWAY',
      serverUser: 'cashier_ali',
      subtotal: 1800,
      discountPercent: 0,
      discountAmount: 0,
      deliveryCharge: 0,
      packingCharge: 0,
      taxPercent: 0,
      taxAmount: 0,
      otherCharge: 0,
      total: 1800,
      payments: [{ method: 'Online', amount: 1800 }],
    });
    expect(sale1Id).toBeGreaterThan(0);
    expect(sale2Id).toBeGreaterThan(0);

    const closed = await ctxA.shift.closeShift('cashier_ali', { countedCash: 4300, note: 'Evening drawer ok' }, 'CASHIER');
    expect(closed.syncedToCloud).toBe(true);
    expect(closed.openedBy).toBe('cashier_ali');
    expect(closed.orderCount).toBe(2);

    await ctxA.sync.flushPendingSyncBeforeLogout(2500);
    ctxA.sync.forgetToken();

    // Device B: Owner opens POS, syncs shift state, inspects Shift Summary & Archived Shift Orders
    cloud.setRole('OWNER');
    const deviceB = createDeviceStore();
    const ctxB = await loadDeviceContext(deviceB, true);
    await ctxB.sync.syncNow({ mode: 'full' });
    await ctxB.sync.syncShiftState();

    const ownerReport = await ctxB.shift.buildShiftReport();
    expect(ownerReport.orderCount).toBe(0);
    expect(ownerReport.openingCash).toBe(0);
    expect(ownerReport.startedAt).toBe(closed.closedAt);

    const archivedOnB = await ctxB.shift.getClosedShiftReports();
    expect(archivedOnB).toHaveLength(1);
    expect(archivedOnB[0]).toMatchObject({
      id: closed.id,
      openedBy: 'cashier_ali',
      closedBy: 'cashier_ali',
      openingCash: 3000,
      expectedDrawerCash: 4300,
      countedCash: 4300,
      variance: 0,
      totalSales: 3100,
      orderCount: 2,
      note: 'Evening drawer ok',
    });

    const archivedSalesOnB = ctxB.shift.getSalesForShift([...deviceB.sales.values()], archivedOnB[0]);
    expect(archivedSalesOnB).toHaveLength(2);
    expect(archivedSalesOnB.every((s) => s.shiftId === closed.id)).toBe(true);
  });

  it('queues shift-close writes in sync.outbox when token drops mid-close on a previously synced device and flushes on next login', async () => {
    const cloud = createMockCloud();
    vi.stubGlobal('fetch', cloud.fetchMock);

    const deviceA = createDeviceStore();
    const ctxA = await loadDeviceContext(deviceA, true);
    await ctxA.sync.syncNow({ mode: 'full' });
    await ctxA.shift.setOpeningCash(2000, 'cashier_sana');
    await ctxA.sales.recordSale({
      items: [{ id: 'm1', menuItemId: 'm1', name: 'Burger', price: 700, qty: 1 }],
      orderType: 'DINE_IN',
      serverUser: 'cashier_sana',
      subtotal: 700,
      discountPercent: 0,
      discountAmount: 0,
      deliveryCharge: 0,
      packingCharge: 0,
      taxPercent: 0,
      taxAmount: 0,
      otherCharge: 0,
      total: 700,
      payments: [{ method: 'Cash', amount: 700 }],
    });
    await ctxA.sync.flushPendingSyncBeforeLogout(1000);

    // Token vanishes (session expired / offline logout race) BEFORE closeShift writes
    ctxA.sync.forgetToken();
    const closedOffline = await ctxA.shift.closeShift('cashier_sana', { countedCash: 2700 }, 'CASHIER');
    expect(closedOffline.syncedToCloud).toBe(false);

    const outbox = JSON.parse(deviceA.settings.get('sync.outbox')!.value);
    expect(outbox.upserts.tableOrders).toContain('setting_closedShiftReports');
    expect(outbox.upserts.tableOrders).toContain('setting_shiftStartTime');

    // Re-login as another account on same device -> flushes outbox BEFORE pulling so cloud never clobbers close
    const ctxA2 = await loadDeviceContext(deviceA, true);
    await ctxA2.sync.syncNow({ mode: 'poll' });

    const deviceB = createDeviceStore();
    const ctxB = await loadDeviceContext(deviceB, true);
    await ctxB.sync.syncNow({ mode: 'full' });
    const archivedOnB = await ctxB.shift.getClosedShiftReports();
    expect(archivedOnB).toHaveLength(1);
    expect(archivedOnB[0].id).toBe(closedOffline.id);
    expect(await ctxB.shift.getShiftStart()).toBe(closedOffline.closedAt);
  });

  it('prevents double-closing the same shift when Device A closed first and Device B holds a stale shiftStartTime', async () => {
    const cloud = createMockCloud();
    vi.stubGlobal('fetch', cloud.fetchMock);

    // Device A closes current shift
    const deviceA = createDeviceStore();
    const ctxA = await loadDeviceContext(deviceA, true);
    await ctxA.sync.syncNow({ mode: 'full' });
    const staleShiftStart = await ctxA.shift.getShiftStart();

    // Device B initially opened at the same staleShiftStart
    const deviceB = createDeviceStore();
    const ctxB = await loadDeviceContext(deviceB, true);
    await ctxB.sync.syncNow({ mode: 'full' });
    expect(await ctxB.shift.getShiftStart()).toBe(staleShiftStart);

    // Now Device A closes the shift
    activeStore = deviceA;
    vi.resetModules();
    const ctxA2 = await loadDeviceContext(deviceA, true);
    const closedByA = await ctxA2.shift.closeShift('cashier_1', { countedCash: 1500 }, 'CASHIER', {
      expectedShiftStart: staleShiftStart,
    });

    // Device B tries to close with its stale expectedShiftStart -> syncShiftState runs first & throws ShiftAlreadyClosedError
    activeStore = deviceB;
    vi.resetModules();
    const ctxB2 = await loadDeviceContext(deviceB, true);
    await expect(
      ctxB2.shift.closeShift('manager_2', { countedCash: 1500 }, 'MANAGER', {
        expectedShiftStart: staleShiftStart,
      }),
    ).rejects.toThrowError(ctxB2.shift.ShiftAlreadyClosedError);

    const archivedOnB = await ctxB2.shift.getClosedShiftReports();
    expect(archivedOnB).toHaveLength(1);
    expect(archivedOnB[0].id).toBe(closedByA.id);
  });

  it('preserves overnight shiftStartTime across fresh logins after midnight without deleting shift settings', async () => {
    vi.useFakeTimers();
    const cloud = createMockCloud();
    vi.stubGlobal('fetch', cloud.fetchMock);

    // Device A starts an evening shift at 6:00 PM Dec 17 and sells an order at 11:30 PM Dec 17
    vi.setSystemTime(new Date('2026-12-17T18:00:00Z'));
    const deviceA = createDeviceStore();
    const ctxA = await loadDeviceContext(deviceA, true);
    await ctxA.shift.setOpeningCash(4000, 'cashier_night');
    vi.setSystemTime(new Date('2026-12-17T23:30:00Z'));
    await ctxA.sales.recordSale({
      items: [{ id: 'm1', menuItemId: 'm1', name: 'Deal 1', price: 1200, qty: 1 }],
      orderType: 'DINE_IN',
      serverUser: 'cashier_night',
      subtotal: 1200,
      discountPercent: 0,
      discountAmount: 0,
      deliveryCharge: 0,
      packingCharge: 0,
      taxPercent: 0,
      taxAmount: 0,
      otherCharge: 0,
      total: 1200,
      payments: [{ method: 'Cash', amount: 1200 }],
    });
    await ctxA.sync.flushPendingSyncBeforeLogout(1000);

    // Simulate Owner opening a brand-new phone/browser at 2:00 AM Dec 18 after midnight
    vi.setSystemTime(new Date('2026-12-18T02:00:00Z'));
    const deviceB = createDeviceStore();
    // Seed an unrelated setting to mimic a fresh device where ensureShiftStart() runs BEFORE syncNow()
    const ctxB = await loadDeviceContext(deviceB, true);
    await ctxB.auth.initializeApp();
    // ensureShiftStart must NOT persist a midnight local start when no shiftStartTime is cached yet
    expect(deviceB.settings.has('shiftStartTime')).toBe(false);

    await ctxB.sync.syncNow({ mode: 'full' });
    await ctxB.sync.syncShiftState();

    const reportOnB = await ctxB.shift.buildShiftReport();
    expect(reportOnB.startedAt).toBe(deviceA.settings.get('shiftStartTime')?.value);
    expect(reportOnB.openedBy).toBe('cashier_night');
    expect(reportOnB.openingCash).toBe(4000);
    expect(reportOnB.orderCount).toBe(1);
    expect(reportOnB.totalSales).toBe(1200);
  });

  it('guards against slow device clock skew on recordSale and pushSale updatedAt watermarks', async () => {
    vi.useFakeTimers();
    const cloud = createMockCloud();
    vi.stubGlobal('fetch', cloud.fetchMock);

    // Device A (accurate clock) sets shiftStartTime at 12:00:00Z and sells at 12:05:00Z
    vi.setSystemTime(new Date('2026-12-18T12:00:00.000Z'));
    const deviceA = createDeviceStore();
    const ctxA = await loadDeviceContext(deviceA, true);
    await ctxA.sync.syncNow({ mode: 'full' });
    await ctxA.shift.setOpeningCash(1000, 'owner');
    vi.setSystemTime(new Date('2026-12-18T12:05:00.000Z'));
    await ctxA.sales.recordSale({
      items: [{ id: 'm1', menuItemId: 'm1', name: 'Fries', price: 300, qty: 1 }],
      orderType: 'TAKEAWAY',
      serverUser: 'owner',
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
    });
    await ctxA.sync.flushPendingSyncBeforeLogout(1000);

    // Device B (clock 30 minutes slow -> 11:35:00Z!) syncs and sells an order
    vi.setSystemTime(new Date('2026-12-18T11:35:00.000Z'));
    const deviceB = createDeviceStore();
    const ctxB = await loadDeviceContext(deviceB, true);
    await ctxB.sync.syncNow({ mode: 'full' });

    const slowSaleId = await ctxB.sales.recordSale({
      items: [{ id: 'm2', menuItemId: 'm2', name: 'Wrap', price: 550, qty: 1 }],
      orderType: 'TAKEAWAY',
      serverUser: 'cashier_slow',
      subtotal: 550,
      discountPercent: 0,
      discountAmount: 0,
      deliveryCharge: 0,
      packingCharge: 0,
      taxPercent: 0,
      taxAmount: 0,
      otherCharge: 0,
      total: 550,
      payments: [{ method: 'Cash', amount: 550 }],
    });
    await ctxB.sync.flushPendingSyncBeforeLogout(1000);

    const slowSale = deviceB.sales.get(slowSaleId)!;
    const syncedStartMs = Date.parse(await ctxB.shift.getShiftStart());
    expect(Date.parse(slowSale.timestamp)).toBeGreaterThanOrEqual(syncedStartMs);

    // Device A polls (back at 12:10:00Z) and sees Device B's slow-clock sale in active shift
    vi.setSystemTime(new Date('2026-12-18T12:10:00.000Z'));
    activeStore = deviceA;
    vi.resetModules();
    const ctxA2 = await loadDeviceContext(deviceA, true);
    await ctxA2.sync.syncShiftState();

    const reportOnA = await ctxA2.shift.buildShiftReport();
    expect(reportOnA.orderCount).toBe(2);
    expect(reportOnA.totalSales).toBe(850);
  });

  it('generates collision-free monotonic auditLog IDs and self-heals legacy 403 auditLog collisions on non-Owner accounts', async () => {
    const cloud = createMockCloud();
    vi.stubGlobal('fetch', cloud.fetchMock);

    // Seed an existing cloud auditLog with id=1 created by Owner earlier
    cloud.collections.auditLogs.set('1', {
      name: 'projects/test-proj/databases/(default)/documents/auditLogs/1',
      fields: encodeFields({ action: 'LOGIN', user: 'owner', timestamp: '2026-12-18T08:00:00Z' }),
      updateTime: '2026-12-18T08:00:00Z',
    });

    cloud.setRole('CASHIER');
    const deviceB = createDeviceStore();
    // Simulate a legacy queued auditLogs/1 update already persisted in non-Owner outbox before sync loads
    deviceB.auditLogs.set(1, { id: 1, action: 'LOCAL_COLLISION', user: 'cashier_1', timestamp: '2026-12-18T09:00:00Z' });
    deviceB.settings.set('sync.outbox', {
      key: 'sync.outbox',
      value: JSON.stringify({ upserts: { auditLogs: ['1'] }, deletes: {} }),
    });
    const ctxB = await loadDeviceContext(deviceB, true);
    await ctxB.sync.syncNow({ mode: 'full' });

    const outboxAfterFirst = JSON.parse(deviceB.settings.get('sync.outbox')!.value);
    expect(outboxAfterFirst.upserts.auditLogs).toEqual([]);
    expect(ctxB.sync.getSyncStatus().state).toBe('idle');

    // Generate two new audit logs -> IDs are large, unique, monotonic and succeed for CASHIER
    await ctxB.audit.logAudit('SHIFT_CLOSE', 'Closed cleanly', 'cashier_1');
    await ctxB.audit.logAudit('OPENING_CASH_SET', 'Float 2000', 'cashier_1');
    const ids = [...deviceB.auditLogs.keys()].filter((id) => id !== 1);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBeGreaterThan(1_000_000);
    expect(ids[1]).toBeGreaterThan(ids[0]);

    // Queue & flush the new collision-free auditLogs as CASHIER -> succeeds as CREATE without 403!
    deviceB.settings.set('sync.outbox', {
      key: 'sync.outbox',
      value: JSON.stringify({ upserts: { auditLogs: ids.map(String) }, deletes: {} }),
    });
    const ctxB2 = await loadDeviceContext(deviceB, true);
    await ctxB2.sync.syncNow({ mode: 'poll' });

    const outboxAfter = JSON.parse(deviceB.settings.get('sync.outbox')!.value);
    expect(outboxAfter.upserts.auditLogs).toEqual([]);
    expect(ctxB2.sync.getSyncStatus().state).toBe('idle');
    for (const newId of ids) {
      expect(cloud.collections.auditLogs.has(String(newId))).toBe(true);
    }
  });

  it('BUG-027: self-heals stranded pre-outbox shift closes from laptop despite matching snapshot timestamps and syncs exact 0 state + archived orders to mobile', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-18T00:00:00.000Z'));

    const cloud = createMockCloud();
    vi.stubGlobal('fetch', cloud.fetchMock);

    const dec15Shift = {
      id: 'SHIFT_1797330483183',
      startedAt: '2026-12-13T21:15:17.711Z',
      closedAt: '2026-12-15T10:28:02.879Z',
      closedBy: 'rehan919',
      totalSales: 111704,
      orderCount: 76,
    };
    const dec17Shift = {
      id: 'SHIFT_1797542179628',
      startedAt: '2026-12-16T21:00:44.240Z',
      closedAt: '2026-12-17T21:16:19.308Z',
      closedBy: 'mianzeeshan319',
      openingCash: 3000,
      expectedDrawerCash: 157340,
      countedCash: 157340,
      variance: 0,
      totalSales: 154340,
      orderCount: 97,
    };

    // Cloud is stuck at Dec 15 shift settings + stale Dec 17 opening cash while Dec 17 sales exist
    const closedUpdateTime = '2026-12-15T10:29:31.047764Z';
    const startUpdateTime = '2026-12-15T10:29:32.418650Z';
    const openingUpdateTime = '2026-12-16T21:01:00.000000Z';
    cloud.collections.tableOrders.set('setting_closedShiftReports', {
      name: 'projects/test-proj/databases/(default)/documents/tableOrders/setting_closedShiftReports',
      fields: encodeFields({ key: 'closedShiftReports', value: JSON.stringify([dec15Shift]) }),
      updateTime: closedUpdateTime,
    });
    cloud.collections.tableOrders.set('setting_shiftStartTime', {
      name: 'projects/test-proj/databases/(default)/documents/tableOrders/setting_shiftStartTime',
      fields: encodeFields({ key: 'shiftStartTime', value: '2026-12-15T10:28:02.879Z' }),
      updateTime: startUpdateTime,
    });
    cloud.collections.tableOrders.set('setting_shiftOpeningCash', {
      name: 'projects/test-proj/databases/(default)/documents/tableOrders/setting_shiftOpeningCash',
      fields: encodeFields({ key: 'shiftOpeningCash', value: '3000' }),
      updateTime: openingUpdateTime,
    });
    cloud.collections.tableOrders.set('sync_versions_v1', {
      name: 'projects/test-proj/databases/(default)/documents/tableOrders/sync_versions_v1',
      fields: encodeFields({
        c_tableOrders: { d_laptop01: '1797169232114_16' },
        c_sales: { d_laptop01: '1797513020011_1' },
      }),
      updateTime: '2026-12-17T21:16:00.000Z',
    });

    cloud.collections.sales.set('CLOUD_DEC17_1', {
      name: 'projects/test-proj/databases/(default)/documents/sales/CLOUD_DEC17_1',
      fields: encodeFields({
        localId: 1201,
        orderNumber: 'HBR-1201',
        shiftId: 'SHIFT_1797542179628',
        orderType: 'DINE_IN',
        serverUser: 'mianzeeshan319',
        items: [{ id: 'm1', menuItemId: 'm1', name: 'Deal 1', price: 86000, qty: 1 }],
        subtotal: 86000,
        discountPercent: 0,
        discountAmount: 0,
        deliveryCharge: 0,
        packingCharge: 0,
        taxPercent: 0,
        taxAmount: 0,
        otherCharge: 0,
        total: 86000,
        payments: [{ method: 'Cash', amount: 86000 }],
        totalReceived: 86000,
        totalChange: 0,
        createdAt: '2026-12-17T16:30:00.000Z',
        updatedAt: '2026-12-17T21:16:30.000Z',
      }),
      updateTime: '2026-12-17T21:16:30.000Z',
    });
    cloud.collections.sales.set('CLOUD_DEC17_2', {
      name: 'projects/test-proj/databases/(default)/documents/sales/CLOUD_DEC17_2',
      fields: encodeFields({
        localId: 1202,
        orderNumber: 'HBR-1202',
        shiftId: 'SHIFT_1797542179628',
        orderType: 'TAKEAWAY',
        serverUser: 'mianzeeshan319',
        items: [{ id: 'm2', menuItemId: 'm2', name: 'Karahi', price: 68340, qty: 1 }],
        subtotal: 68340,
        discountPercent: 0,
        discountAmount: 0,
        deliveryCharge: 0,
        packingCharge: 0,
        taxPercent: 0,
        taxAmount: 0,
        otherCharge: 0,
        total: 68340,
        payments: [{ method: 'Cash', amount: 68340 }],
        totalReceived: 68340,
        totalChange: 0,
        createdAt: '2026-12-17T19:45:00.000Z',
        updatedAt: '2026-12-17T21:16:35.000Z',
      }),
      updateTime: '2026-12-17T21:16:35.000Z',
    });

    // Laptop (deviceA): closed Dec 17 locally before BUG-025 -> empty outbox & Dec 15 snapshot timestamps
    const laptopStore = createDeviceStore();
    laptopStore.settings.set('sync.deviceId', { key: 'sync.deviceId', value: 'd_laptop01' });
    laptopStore.settings.set('closedShiftReports', {
      key: 'closedShiftReports',
      value: JSON.stringify([dec17Shift, dec15Shift]),
    });
    laptopStore.settings.set('shiftStartTime', { key: 'shiftStartTime', value: '2026-12-17T21:16:19.308Z' });
    laptopStore.settings.set('shiftOpeningCash', { key: 'shiftOpeningCash', value: '0' });
    laptopStore.settings.set('sync.outbox', {
      key: 'sync.outbox',
      value: JSON.stringify({ upserts: {}, deletes: {} }),
    });
    laptopStore.settings.set('sync.snapshot', {
      key: 'sync.snapshot',
      value: JSON.stringify({
        tableOrders: {
          setting_closedShiftReports: closedUpdateTime,
          setting_shiftStartTime: startUpdateTime,
        },
      }),
    });
    laptopStore.settings.set('sync.versions', {
      key: 'sync.versions',
      value: JSON.stringify({
        tableOrders: { d_laptop01: '1797169232114_16' },
        sales: { d_laptop01: '1797513020011_1' },
      }),
    });

    // Mobile (deviceB): stale Dec 15 shiftStartTime + Rs 86,000 sale lacking shiftId even though snapshot matches cloud
    const mobileStore = createDeviceStore();
    mobileStore.settings.set('sync.deviceId', { key: 'sync.deviceId', value: 'd_mobile01' });
    mobileStore.settings.set('closedShiftReports', {
      key: 'closedShiftReports',
      value: JSON.stringify([dec15Shift]),
    });
    mobileStore.settings.set('shiftStartTime', { key: 'shiftStartTime', value: '2026-12-15T10:28:02.879Z' });
    mobileStore.settings.set('shiftOpeningCash', { key: 'shiftOpeningCash', value: '3000' });
    mobileStore.settings.set('sync.outbox', {
      key: 'sync.outbox',
      value: JSON.stringify({ upserts: {}, deletes: {} }),
    });
    mobileStore.settings.set('sync.watermarks', {
      key: 'sync.watermarks',
      value: JSON.stringify({ sales: '2026-12-17T21:17:00.000Z' }),
    });
    mobileStore.settings.set('sync.snapshot', {
      key: 'sync.snapshot',
      value: JSON.stringify({
        tableOrders: {
          setting_closedShiftReports: closedUpdateTime,
          setting_shiftStartTime: startUpdateTime,
          setting_shiftOpeningCash: openingUpdateTime,
        },
        sales: {
          CLOUD_DEC17_1: '2026-12-17T21:16:30.000Z',
        },
      }),
    });
    mobileStore.sales.set(1, {
      id: 1,
      cloudId: 'CLOUD_DEC17_1',
      localId: 1201,
      orderNumber: 'HBR-1201',
      timestamp: '2026-12-17T16:30:00.000Z',
      orderType: 'DINE_IN',
      serverUser: 'mianzeeshan319',
      items: [{ id: 'm1', menuItemId: 'm1', name: 'Deal 1', price: 86000, qty: 1 }],
      subtotal: 86000,
      discountPercent: 0,
      discountAmount: 0,
      deliveryCharge: 0,
      packingCharge: 0,
      taxPercent: 0,
      taxAmount: 0,
      otherCharge: 0,
      total: 86000,
      payments: [{ method: 'Cash', amount: 86000 }],
      totalReceived: 86000,
      totalChange: 0,
    });

    // Confirm mobile pre-sync state matches the user's exact bug report (Dec 17 open, Rs 86k)
    const ctxMobilePre = await loadDeviceContext(mobileStore, true);
    const mobileBefore = await ctxMobilePre.shift.buildShiftReport();
    expect(mobileBefore.orderCount).toBe(1);
    expect(mobileBefore.totalSales).toBe(86000);
    expect(mobileBefore.openingCash).toBe(3000);

    // Laptop runs startup-style reconcileShift poll -> detects drift & self-heals cloud
    const ctxLaptop = await loadDeviceContext(laptopStore, true);
    const changed = await ctxLaptop.sync.syncNow({ mode: 'poll', reconcileShift: true });
    expect(changed).toBe(true);

    const cloudClosed = JSON.parse(
      decodeValue(cloud.collections.tableOrders.get('setting_closedShiftReports')!.fields.value),
    );
    expect(cloudClosed.map((s: any) => s.id)).toEqual(['SHIFT_1797542179628', 'SHIFT_1797330483183']);
    expect(decodeValue(cloud.collections.tableOrders.get('setting_shiftStartTime')!.fields.value)).toBe(
      '2026-12-17T21:16:19.308Z',
    );
    expect(cloud.collections.tableOrders.has('setting_shiftOpeningCash')).toBe(false);

    const manifestFields = decodeFields(cloud.collections.tableOrders.get('sync_versions_v1')!.fields);
    expect(manifestFields.c_tableOrders?.d_laptop01).toBeTruthy();

    const laptopSnapAfter = JSON.parse(laptopStore.settings.get('sync.snapshot')!.value);
    expect(laptopSnapAfter.tableOrders.setting_closedShiftReports).not.toBe(closedUpdateTime);
    expect(laptopSnapAfter.tableOrders.setting_shiftStartTime).not.toBe(startUpdateTime);

    // Second reconcileShift poll on laptop must be completely idempotent (0 writes)
    cloud.requests.length = 0;
    const secondChanged = await ctxLaptop.sync.syncNow({ mode: 'poll', reconcileShift: true });
    expect(secondChanged).toBe(false);
    expect(cloud.requests.some((r) => r.method === 'PATCH' || r.method === 'DELETE')).toBe(false);

    // Mobile opens Shift Summary (syncShiftState) -> drops to 0 and backfills both Dec 17 archived orders with shiftId
    const ctxMobile = await loadDeviceContext(mobileStore, true);
    const mobileSync = await ctxMobile.sync.syncShiftState();
    expect(mobileSync.synced).toBe(true);

    const mobileAfter = await ctxMobile.shift.buildShiftReport();
    expect(mobileAfter.orderCount).toBe(0);
    expect(mobileAfter.totalSales).toBe(0);
    expect(mobileAfter.openingCash).toBe(0);
    expect(mobileAfter.startedAt).toBe('2026-12-17T21:16:19.308Z');

    const mobileArchived = await ctxMobile.shift.getClosedShiftReports();
    expect(mobileArchived.map((s) => s.id)).toEqual(['SHIFT_1797542179628', 'SHIFT_1797330483183']);
    expect(mobileArchived[0].totalSales).toBe(154340);

    const archivedOrders = ctxMobile.shift.getSalesForShift([...mobileStore.sales.values()], mobileArchived[0]);
    expect(archivedOrders).toHaveLength(2);
    expect(archivedOrders.every((s) => s.shiftId === 'SHIFT_1797542179628')).toBe(true);
  });

  it('BUG-027: heals stale local shift state when corrupt snapshot matches cloud and never overwrites overnight cloud shiftStartTime without a newer closed shift', async () => {
    const cloud = createMockCloud();
    vi.stubGlobal('fetch', cloud.fetchMock);

    const closedMorning = {
      id: 'SHIFT_MORNING',
      startedAt: '2026-12-17T06:00:00.000Z',
      closedAt: '2026-12-17T14:00:00.000Z',
      closedBy: 'cashier_1',
      totalSales: 12000,
      orderCount: 14,
    };

    const closedTime = '2026-12-17T14:00:05.000000Z';
    const startTime = '2026-12-17T14:00:05.000000Z';
    const floatTime = '2026-12-17T14:05:00.000000Z';

    cloud.collections.tableOrders.set('setting_closedShiftReports', {
      name: 'projects/test-proj/databases/(default)/documents/tableOrders/setting_closedShiftReports',
      fields: encodeFields({ key: 'closedShiftReports', value: JSON.stringify([closedMorning]) }),
      updateTime: closedTime,
    });
    cloud.collections.tableOrders.set('setting_shiftStartTime', {
      name: 'projects/test-proj/databases/(default)/documents/tableOrders/setting_shiftStartTime',
      fields: encodeFields({ key: 'shiftStartTime', value: '2026-12-17T14:00:00.000Z' }),
      updateTime: startTime,
    });
    cloud.collections.tableOrders.set('setting_shiftOpeningCash', {
      name: 'projects/test-proj/databases/(default)/documents/tableOrders/setting_shiftOpeningCash',
      fields: encodeFields({ key: 'shiftOpeningCash', value: '5000' }),
      updateTime: floatTime,
    });

    // Device B has corrupt snapshot matching cloud updateTimes while holding stale Dec 16 shiftStartTime & missing closed shift
    const deviceB = createDeviceStore();
    deviceB.settings.set('sync.deviceId', { key: 'sync.deviceId', value: 'd_stale01' });
    deviceB.settings.set('closedShiftReports', { key: 'closedShiftReports', value: '[]' });
    deviceB.settings.set('shiftStartTime', { key: 'shiftStartTime', value: '2026-12-16T10:00:00.000Z' });
    deviceB.settings.set('shiftOpeningCash', { key: 'shiftOpeningCash', value: '1000' });
    deviceB.settings.set('sync.snapshot', {
      key: 'sync.snapshot',
      value: JSON.stringify({
        tableOrders: {
          setting_closedShiftReports: closedTime,
          setting_shiftStartTime: startTime,
          setting_shiftOpeningCash: floatTime,
        },
      }),
    });

    const ctxB = await loadDeviceContext(deviceB, true);
    cloud.requests.length = 0;
    await ctxB.sync.syncNow({ mode: 'poll', reconcileShift: true });

    expect(deviceB.settings.get('shiftStartTime')?.value).toBe('2026-12-17T14:00:00.000Z');
    expect(deviceB.settings.get('shiftOpeningCash')?.value).toBe('5000');
    const healedClosed = JSON.parse(deviceB.settings.get('closedShiftReports')!.value);
    expect(healedClosed.map((s: any) => s.id)).toEqual(['SHIFT_MORNING']);
    // Must not overwrite cloud with stale data
    expect(decodeValue(cloud.collections.tableOrders.get('setting_shiftStartTime')!.fields.value)).toBe(
      '2026-12-17T14:00:00.000Z',
    );
    expect(
      cloud.requests.some((r) => (r.method === 'PATCH' || r.method === 'DELETE') && r.path.includes('setting_')),
    ).toBe(false);

    // Device C has a locally fabricated midnight shiftStartTime WITHOUT a newer closed shift
    const deviceC = createDeviceStore();
    deviceC.settings.set('sync.deviceId', { key: 'sync.deviceId', value: 'd_midnyt1' });
    deviceC.settings.set('closedShiftReports', {
      key: 'closedShiftReports',
      value: JSON.stringify([closedMorning]),
    });
    deviceC.settings.set('shiftStartTime', { key: 'shiftStartTime', value: '2026-12-18T00:00:00.000Z' });
    deviceC.settings.set('sync.snapshot', {
      key: 'sync.snapshot',
      value: JSON.stringify({
        tableOrders: {
          setting_closedShiftReports: closedTime,
          setting_shiftStartTime: startTime,
          setting_shiftOpeningCash: floatTime,
        },
      }),
    });

    const ctxC = await loadDeviceContext(deviceC, true);
    cloud.requests.length = 0;
    await ctxC.sync.syncNow({ mode: 'poll', reconcileShift: true });

    // Cloud overnight shiftStartTime (14:00Z Dec 17) must remain untouched!
    expect(decodeValue(cloud.collections.tableOrders.get('setting_shiftStartTime')!.fields.value)).toBe(
      '2026-12-17T14:00:00.000Z',
    );
    expect(
      cloud.requests.some((r) => (r.method === 'PATCH' || r.method === 'DELETE') && r.path.includes('setting_')),
    ).toBe(false);
  });

  it('BUG-028: persists pending sync.dirtyCollections across reload and flushes manifest on mobile visibilitychange hidden', async () => {
    const cloud = createMockCloud();
    vi.stubGlobal('fetch', cloud.fetchMock);

    // Device A pushed a sale (cloudId assigned) but tab reloaded before sync_versions_v1 updated
    const deviceA = createDeviceStore();
    deviceA.settings.set('sync.deviceId', { key: 'sync.deviceId', value: 'd_moba1001' });
    deviceA.settings.set('shiftStartTime', { key: 'shiftStartTime', value: '2026-12-18T10:00:00.000Z' });
    deviceA.settings.set('sync.dirtyCollections', {
      key: 'sync.dirtyCollections',
      value: JSON.stringify(['sales']),
    });
    cloud.collections.sales.set('CLOUD_LOST_MANIFEST', {
      name: 'projects/test-proj/databases/(default)/documents/sales/CLOUD_LOST_MANIFEST',
      fields: encodeFields({
        localId: 10,
        orderNumber: 'HBR-10',
        orderType: 'TAKEAWAY',
        serverUser: 'cashier_a',
        items: [{ id: 'm1', menuItemId: 'm1', name: 'Karahi', price: 1450, qty: 1 }],
        subtotal: 1450,
        discountPercent: 0,
        discountAmount: 0,
        deliveryCharge: 0,
        packingCharge: 0,
        taxPercent: 0,
        taxAmount: 0,
        otherCharge: 0,
        total: 1450,
        payments: [{ method: 'Cash', amount: 1450 }],
        totalReceived: 1450,
        totalChange: 0,
        createdAt: '2026-12-18T10:05:00.000Z',
        updatedAt: '2026-12-18T10:05:00.000Z',
      }),
      updateTime: '2026-12-18T10:05:01.000Z',
    });

    // Device B already synced before that sale
    const deviceB = createDeviceStore();
    deviceB.settings.set('sync.deviceId', { key: 'sync.deviceId', value: 'd_lapb1001' });
    deviceB.settings.set('shiftStartTime', { key: 'shiftStartTime', value: '2026-12-18T10:00:00.000Z' });
    deviceB.settings.set('sync.snapshot', {
      key: 'sync.snapshot',
      value: JSON.stringify({ sales: {}, tableOrders: {} }),
    });
    deviceB.settings.set('sync.watermarks', {
      key: 'sync.watermarks',
      value: JSON.stringify({ sales: '2026-12-18T10:00:00.000Z' }),
    });
    deviceB.settings.set('sync.versions', {
      key: 'sync.versions',
      value: JSON.stringify({ sales: {} }),
    });

    // Device A runs poll after reload -> flushes persisted sync.dirtyCollections to sync_versions_v1!
    const ctxA = await loadDeviceContext(deviceA, true);
    await ctxA.sync.syncNow({ mode: 'poll' });
    expect(deviceA.settings.has('sync.dirtyCollections')).toBe(false);
    const manifestFields = decodeFields(cloud.collections.tableOrders.get('sync_versions_v1')!.fields);
    expect(manifestFields.c_sales?.d_moba1001).toBeTruthy();

    // Device B polls -> receives the sale automatically and Shift Summary reflects Rs 1,450!
    const ctxB = await loadDeviceContext(deviceB, true);
    await ctxB.sync.syncNow({ mode: 'poll' });
    const reportB = await ctxB.shift.buildShiftReport();
    expect(reportB.orderCount).toBe(1);
    expect(reportB.totalSales).toBe(1450);

    // Also verify mobile visibilitychange(hidden) flushes manifest immediately before debounce timer
    vi.useFakeTimers();
    const listeners = new Map<string, () => void>();
    const docMock = {
      hidden: false,
      addEventListener: vi.fn((event: string, fn: () => void) => listeners.set(event, fn)),
      removeEventListener: vi.fn(),
    };
    const winMock = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    vi.stubGlobal('document', docMock);
    vi.stubGlobal('window', winMock);

    const prevStamp = decodeFields(cloud.collections.tableOrders.get('sync_versions_v1')!.fields).c_sales.d_moba1001;
    // Mark deviceA as returning so startSync runs an initial poll and settles before recordSale
    deviceA.settings.set('sync.snapshot', {
      key: 'sync.snapshot',
      value: JSON.stringify({ sales: {}, tableOrders: {} }),
    });
    deviceA.settings.set('sync.versions', {
      key: 'sync.versions',
      value: JSON.stringify({ sales: { d_moba1001: prevStamp } }),
    });
    const ctxA2 = await loadDeviceContext(deviceA, true);
    ctxA2.sync.startSync();
    await vi.advanceTimersByTimeAsync(50);

    const sale2Id = await ctxA2.sales.recordSale({
      items: [{ id: 'm2', menuItemId: 'm2', name: 'Burger', price: 650, qty: 1 }],
      orderType: 'DINE_IN',
      serverUser: 'cashier_a',
      subtotal: 650,
      discountPercent: 0,
      discountAmount: 0,
      deliveryCharge: 0,
      packingCharge: 0,
      taxPercent: 0,
      taxAmount: 0,
      otherCharge: 0,
      total: 650,
      payments: [{ method: 'Cash', amount: 650 }],
    });
    expect(sale2Id).toBeGreaterThan(0);
    // Let pushSale complete POST /sales while still inside 250ms manifest debounce
    await vi.advanceTimersByTimeAsync(20);
    expect(deviceA.settings.has('sync.dirtyCollections')).toBe(true);

    // Switch app on mobile -> visibilitychange with hidden=true flushes sync_versions_v1 with keepalive!
    docMock.hidden = true;
    listeners.get('visibilitychange')?.();
    await vi.advanceTimersByTimeAsync(20);
    const nextStamp = decodeFields(cloud.collections.tableOrders.get('sync_versions_v1')!.fields).c_sales.d_moba1001;
    expect(nextStamp).not.toBe(prevStamp);
    expect(deviceA.settings.has('sync.dirtyCollections')).toBe(false);
    ctxA2.sync.stopSync();
  });

  it('BUG-028: syncs server clock from Firestore Date header / readTime so skewed devices never miss live sales', async () => {
    vi.useFakeTimers();
    const serverIso = '2026-12-18T21:30:00.000Z';
    const cloud = createMockCloud();
    const clockFetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const res = await cloud.fetchMock(input, init);
      const headers = new Headers(res.headers);
      headers.set('Date', 'Fri, 18 Dec 2026 21:30:00 GMT');
      const rawText = await res.text();
      // Keep mock :runQuery readTime and updateTime consistent with Google server UTC clock
      const syncedText = rawText
        .replace(/"readTime":"2026-12-18T10:[^"]+"/g, `"readTime":"${serverIso}"`)
        .replace(/"updateTime":"2026-12-18T10:[^"]+"/g, `"updateTime":"${serverIso}"`);
      return new Response(syncedText, { status: res.status, headers });
    });
    vi.stubGlobal('fetch', clockFetch);

    // Device A clock is 30 min slow (21:00Z while server is 21:30Z)
    vi.setSystemTime(new Date('2026-12-18T21:00:00.000Z'));
    const deviceA = createDeviceStore();
    deviceA.settings.set('sync.deviceId', { key: 'sync.deviceId', value: 'd_slowa001' });
    deviceA.settings.set('shiftStartTime', { key: 'shiftStartTime', value: '2026-12-18T18:00:00.000Z' });
    const ctxA = await loadDeviceContext(deviceA, true);
    await ctxA.sync.syncNow({ mode: 'poll' }); // learns server clock offset (+30m) from Date header

    await ctxA.sales.recordSale({
      items: [{ id: 'm1', menuItemId: 'm1', name: 'Platter', price: 2500, qty: 1 }],
      orderType: 'DINE_IN',
      serverUser: 'cashier_slow',
      subtotal: 2500,
      discountPercent: 0,
      discountAmount: 0,
      deliveryCharge: 0,
      packingCharge: 0,
      taxPercent: 0,
      taxAmount: 0,
      otherCharge: 0,
      total: 2500,
      payments: [{ method: 'Cash', amount: 2500 }],
    });
    await ctxA.sync.flushPendingSyncBeforeLogout(1000);

    const cloudSale = [...cloud.collections.sales.values()][0];
    expect(String(decodeValue(cloudSale.fields.updatedAt)) >= serverIso).toBe(true);

    // Device B has a future-skewed watermark (22:00Z, 30 min ahead of server) -> still pulls the 21:30Z live sale!
    vi.setSystemTime(new Date('2026-12-18T21:30:00.000Z'));
    const deviceB = createDeviceStore();
    deviceB.settings.set('sync.deviceId', { key: 'sync.deviceId', value: 'd_fastb001' });
    deviceB.settings.set('shiftStartTime', { key: 'shiftStartTime', value: '2026-12-18T18:00:00.000Z' });
    deviceB.settings.set('sync.snapshot', {
      key: 'sync.snapshot',
      value: JSON.stringify({ sales: {}, tableOrders: {} }),
    });
    deviceB.settings.set('sync.watermarks', {
      key: 'sync.watermarks',
      value: JSON.stringify({ sales: '2026-12-18T22:00:00.000Z' }),
    });
    deviceB.settings.set('sync.versions', {
      key: 'sync.versions',
      value: JSON.stringify({ sales: {} }),
    });

    const ctxB = await loadDeviceContext(deviceB, true);
    await ctxB.sync.syncNow({ mode: 'poll' });
    const reportB = await ctxB.shift.buildShiftReport();
    expect(reportB.orderCount).toBe(1);
    expect(reportB.totalSales).toBe(2500);
  });

  it('BUG-028: manual Sync button reconciles missed shift sales and stale voided/refundedAmount state despite matching snapshot', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-18T22:00:00.000Z'));
    const cloud = createMockCloud();
    vi.stubGlobal('fetch', cloud.fetchMock);

    cloud.collections.sales.set('CLOUD_MISSED', {
      name: 'projects/test-proj/databases/(default)/documents/sales/CLOUD_MISSED',
      fields: encodeFields({
        localId: 501,
        orderNumber: 'HBR-501',
        orderType: 'DELIVERY',
        serverUser: 'rehan919',
        items: [{ id: 'm1', menuItemId: 'm1', name: 'Deal 2', price: 1800, qty: 1 }],
        subtotal: 1800,
        discountPercent: 0,
        discountAmount: 0,
        deliveryCharge: 0,
        packingCharge: 0,
        taxPercent: 0,
        taxAmount: 0,
        otherCharge: 0,
        total: 1800,
        payments: [{ method: 'Cash', amount: 1800 }],
        totalReceived: 1800,
        totalChange: 0,
        createdAt: '2026-12-18T19:00:00.000Z',
        updatedAt: '2026-12-18T19:00:00.000Z',
      }),
      updateTime: '2026-12-18T19:00:01.000Z',
    });
    cloud.collections.sales.set('CLOUD_VOIDED_MISMATCH', {
      name: 'projects/test-proj/databases/(default)/documents/sales/CLOUD_VOIDED_MISMATCH',
      fields: encodeFields({
        localId: 502,
        orderNumber: 'HBR-502',
        orderType: 'TAKEAWAY',
        serverUser: 'rehan919',
        items: [{ id: 'm2', menuItemId: 'm2', name: 'Fries', price: 500, qty: 1 }],
        subtotal: 500,
        discountPercent: 0,
        discountAmount: 0,
        deliveryCharge: 0,
        packingCharge: 0,
        taxPercent: 0,
        taxAmount: 0,
        otherCharge: 0,
        total: 500,
        voided: true,
        voidReason: 'VOIDED',
        payments: [{ method: 'Cash', amount: 500 }],
        totalReceived: 500,
        totalChange: 0,
        createdAt: '2026-12-18T19:10:00.000Z',
        updatedAt: '2026-12-18T19:15:00.000Z',
      }),
      updateTime: '2026-12-18T19:15:01.000Z',
    });

    const deviceB = createDeviceStore();
    deviceB.settings.set('sync.deviceId', { key: 'sync.deviceId', value: 'd_manualb1' });
    deviceB.settings.set('shiftStartTime', { key: 'shiftStartTime', value: '2026-12-18T18:00:00.000Z' });
    deviceB.settings.set('sync.watermarks', {
      key: 'sync.watermarks',
      value: JSON.stringify({ sales: '2026-12-18T21:55:00.000Z' }),
    });
    deviceB.settings.set('sync.snapshot', {
      key: 'sync.snapshot',
      value: JSON.stringify({
        tableOrders: {},
        sales: {
          CLOUD_VOIDED_MISMATCH: '2026-12-18T19:15:01.000Z',
        },
      }),
    });
    deviceB.sales.set(1, {
      id: 1,
      cloudId: 'CLOUD_VOIDED_MISMATCH',
      localId: 502,
      orderNumber: 'HBR-502',
      timestamp: '2026-12-18T19:10:00.000Z',
      orderType: 'TAKEAWAY',
      serverUser: 'rehan919',
      items: [{ id: 'm2', menuItemId: 'm2', name: 'Fries', price: 500, qty: 1 }],
      subtotal: 500,
      discountPercent: 0,
      discountAmount: 0,
      deliveryCharge: 0,
      packingCharge: 0,
      taxPercent: 0,
      taxAmount: 0,
      otherCharge: 0,
      total: 500,
      voided: false,
      payments: [{ method: 'Cash', amount: 500 }],
      totalReceived: 500,
      totalChange: 0,
    });

    const ctxB = await loadDeviceContext(deviceB, true);
    await ctxB.sync.syncNow({ mode: 'poll', manual: true });

    const reportB = await ctxB.shift.buildShiftReport();
    expect(reportB.orderCount).toBe(1);
    expect(reportB.totalSales).toBe(1800);
    expect(deviceB.sales.get(1)?.voided).toBe(true);
  });

  it('Slice 63: syncs Owner shift delete tombstones and total-sales edits across devices without resurrecting duplicates', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-22T01:00:00.000Z'));
    const cloud = createMockCloud();
    vi.stubGlobal('fetch', cloud.fetchMock);

    const shiftKeep = {
      id: 'SHIFT_KEEP',
      startedAt: '2026-12-20T08:00:00.000Z',
      closedAt: '2026-12-20T22:00:00.000Z',
      closedBy: 'manager1',
      openingCash: 5000,
      expectedDrawerCash: 25000,
      countedCash: 25000,
      variance: 0,
      netCash: 20000,
      cardCollected: 10000,
      onlineCollected: 0,
      totalSales: 30000,
      orderCount: 15,
      note: 'Original longer note',
    };
    const shiftDup = {
      ...shiftKeep,
      id: 'SHIFT_DUP',
      closedBy: 'owner',
    };
    const initialSerialized = JSON.stringify([shiftKeep, shiftDup]);

    const deviceA = createDeviceStore();
    deviceA.settings.set('sync.deviceId', { key: 'sync.deviceId', value: 'd_ownera01' });
    deviceA.settings.set('closedShiftReports', { key: 'closedShiftReports', value: initialSerialized });
    deviceA.settings.set('shiftStartTime', { key: 'shiftStartTime', value: '2026-12-20T22:00:00.000Z' });

    const deviceB = createDeviceStore();
    deviceB.settings.set('sync.deviceId', { key: 'sync.deviceId', value: 'd_staleB01' });
    deviceB.settings.set('closedShiftReports', { key: 'closedShiftReports', value: initialSerialized });
    deviceB.settings.set('shiftStartTime', { key: 'shiftStartTime', value: '2026-12-20T22:00:00.000Z' });

    // Seed cloud with both duplicate shifts
    const ctxA = await loadDeviceContext(deviceA, true);
    await ctxA.sync.syncNow({ mode: 'poll', reconcileShift: true });
    const ctxB = await loadDeviceContext(deviceB, true);
    await ctxB.sync.syncNow({ mode: 'poll', reconcileShift: true });

    // Device A deletes SHIFT_DUP and edits SHIFT_KEEP totalSales (clearing note!)
    await ctxA.shift.deleteClosedShift('SHIFT_DUP', 'owner', 'OWNER');
    vi.setSystemTime(new Date('2026-12-22T01:05:00.000Z'));
    await ctxA.shift.updateClosedShift(
      'SHIFT_KEEP',
      { totalSales: 28000, netCash: 18000, openingCash: 5000, countedCash: 23000, note: '' },
      'owner',
      'OWNER',
    );
    await ctxA.sync.flushPendingSyncBeforeLogout(1000);

    // Device B (still holding SHIFT_DUP and old 30k SHIFT_KEEP) polls -> removes SHIFT_DUP & applies 28k edit!
    const ctxB2 = await loadDeviceContext(deviceB, true);
    await ctxB2.sync.syncNow({ mode: 'poll', reconcileShift: true });

    const reportsB = await ctxB2.shift.getClosedShiftReports();
    expect(reportsB.map((r) => r.id)).toEqual(['SHIFT_KEEP']);
    expect(reportsB[0].totalSales).toBe(28000);
    expect(reportsB[0].expectedDrawerCash).toBe(23000);
    expect(reportsB[0].variance).toBe(0);
    expect(reportsB[0].editedBy).toBe('owner');
    expect(reportsB[0].note).toBeUndefined();

    // Even after a second sync cycle from Device A, SHIFT_DUP never resurrects
    await ctxA.sync.syncNow({ mode: 'poll', reconcileShift: true });
    const reportsA = await ctxA.shift.getClosedShiftReports();
    expect(reportsA.map((r) => r.id)).toEqual(['SHIFT_KEEP']);
    expect(reportsA[0].totalSales).toBe(28000);
  });
});
