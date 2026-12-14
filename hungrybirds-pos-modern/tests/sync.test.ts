import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeValue, encodeFields } from '../src/lib/syncMap';

const ALL_COLLECTION_NAMES = [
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
] as const;

interface StoreState {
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

function createDeviceStore(): StoreState {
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

let activeStore: StoreState = createDeviceStore();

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
    },
    toArray: async () => [...activeStore.sales.values()],
    where: (field: string) => ({
      equals: (val: string) => ({
        first: async () => [...activeStore.sales.values()].find((s) => s[field] === val),
        delete: async () => {
          for (const [k, s] of activeStore.sales.entries()) {
            if (s[field] === val) activeStore.sales.delete(k);
          }
        },
      }),
    }),
  },
  onlineOrders: {
    get: async (id: number) => activeStore.onlineOrders.get(id),
    add: async (row: any) => {
      const id = activeStore.onlineOrders.size + 1;
      activeStore.onlineOrders.set(id, { ...row, id });
      return id;
    },
    put: async (row: any) => {
      activeStore.onlineOrders.set(row.id, { ...row });
    },
    toArray: async () => [...activeStore.onlineOrders.values()],
    where: () => ({
      equals: (cloudId: string) => ({
        first: async () => [...activeStore.onlineOrders.values()].find((o) => o.cloudId === cloudId),
      }),
    }),
  },
  users: {
    count: async () => activeStore.users.size,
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
  clear() {
    this.map.clear();
  }
}

interface CloudDoc {
  name: string;
  fields: Record<string, any>;
  updateTime: string;
}

function createMockCloud() {
  const collections: Record<string, Map<string, CloudDoc>> = {
    sales: new Map(),
    onlineOrders: new Map(),
  };
  for (const name of ALL_COLLECTION_NAMES) {
    collections[name] = new Map();
  }

  let tick = 1;
  let saleSeq = 1;
  let failDeletesWith: number | null = null;
  let failGets = false;
  let failRefresh = false;
  let failWith429: { retryAfter?: string } | null = null;
  const requests: Array<{ method: string; path: string }> = [];

  const nextTime = () => `2026-11-21T10:00:${String(tick++).padStart(2, '0')}Z`;

  const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const urlStr = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();

    if (urlStr.includes('securetoken.googleapis.com')) {
      if (failRefresh) throw new TypeError('Failed to fetch');
      return new Response(
        JSON.stringify({ id_token: 'refreshed-id', refresh_token: 'refreshed-rt', expires_in: '3600' }),
        { status: 200 },
      );
    }

    const parsed = new URL(urlStr);
    const marker = '/documents';
    const docIdx = parsed.pathname.indexOf(marker);
    const tail = docIdx >= 0 ? parsed.pathname.slice(docIdx + marker.length) : parsed.pathname;
    requests.push({ method, path: tail });

    if (failWith429) {
      const headers = failWith429.retryAfter ? { 'Retry-After': failWith429.retryAfter } : undefined;
      return new Response(
        JSON.stringify({ error: { code: 429, status: 'RESOURCE_EXHAUSTED' } }),
        { status: 429, headers },
      );
    }

    if (tail === ':runQuery' && method === 'POST') {
      if (failGets) throw new TypeError('Network unreachable');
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
        if (op === 'IN') {
          const allowed = (filter.value?.arrayValue?.values ?? []).map(decodeValue);
          matching = matching.filter((d) => allowed.includes(decodeValue(d.fields?.[fieldPath])));
        } else if (op === 'GREATER_THAN_OR_EQUAL') {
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

    if (!store) return new Response(JSON.stringify({}), { status: 404 });

    // Real Cloud Firestore rejects any document ID matching __.*__ with HTTP 400 INVALID_ARGUMENT.
    if (docId && /^__.*__$/.test(docId)) {
      return new Response(
        JSON.stringify({
          error: {
            code: 400,
            status: 'INVALID_ARGUMENT',
            message: `Document name "${docId}" cannot match "__.*__".`,
          },
        }),
        { status: 400 },
      );
    }

    if (method === 'GET' && !docId) {
      if (failGets) throw new TypeError('Network unreachable');
      return new Response(JSON.stringify({ documents: [...store.values()] }), { status: 200 });
    }

    if (method === 'GET' && docId) {
      if (failGets) throw new TypeError('Network unreachable');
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
              nextFields[topKey] = {
                mapValue: { fields: { ...prevSub, [subKey]: subVal } },
              };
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
      return new Response(JSON.stringify({}), { status: 200 });
    }

    return new Response('{}', { status: 400 });
  });

  return {
    collections,
    fetchMock,
    requests,
    clearRequests() {
      requests.length = 0;
    },
    setFailDeletes(status: number | null) {
      failDeletesWith = status;
    },
    setFailGets(value: boolean) {
      failGets = value;
    },
    setFailRefresh(value: boolean) {
      failRefresh = value;
    },
    setFail429(value: { retryAfter?: string } | null) {
      failWith429 = value;
    },
  };
}

let storage: MemoryStorage;
const loadedSyncModules: Array<typeof import('../src/lib/sync')> = [];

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
});

async function loadSyncWithToken(expiresAt = Date.now() + 3_600_000) {
  storage.setItem(
    'hb.syncToken',
    JSON.stringify({ idToken: 'valid-token', refreshToken: 'refresh-token', expiresAt }),
  );
  const mod = await import('../src/lib/sync');
  loadedSyncModules.push(mod);
  return mod;
}

describe('cross-device category deletion sync (end-to-end with mock Firestore)', () => {
  it('propagates deletion of both default and custom categories from Device A to Device B', async () => {
    const cloud = createMockCloud();
    vi.stubGlobal('fetch', cloud.fetchMock);

    // Seed Device A with default categories + 1 custom category
    const deviceA = createDeviceStore();
    activeStore = deviceA;
    const authA = await import('../src/lib/auth');
    await authA.ensureDefaultCategories();
    deviceA.categories.set('CAT_BBQ', { id: 'CAT_BBQ', name: 'BBQ' });

    const syncA = await loadSyncWithToken();
    await syncA.syncNow();
    expect(cloud.collections.categories.has('cat_burgers')).toBe(true);
    expect(cloud.collections.categories.has('CAT_BBQ')).toBe(true);

    // Seed Device B as a second browser with the default categories too, then sync
    const deviceB = createDeviceStore();
    activeStore = deviceB;
    vi.resetModules();
    const authB = await import('../src/lib/auth');
    await authB.ensureDefaultCategories();
    const syncB = await loadSyncWithToken();
    await syncB.syncNow();
    expect(deviceB.categories.has('cat_burgers')).toBe(true);
    expect(deviceB.categories.has('CAT_BBQ')).toBe(true);

    // On Device A: delete BOTH default `cat_burgers` and custom `CAT_BBQ`
    activeStore = deviceA;
    vi.resetModules();
    const syncA2 = await loadSyncWithToken();
    deviceA.categories.delete('cat_burgers');
    await syncA2.pushCategory('cat_burgers');
    deviceA.categories.delete('CAT_BBQ');
    await syncA2.pushCategory('CAT_BBQ');

    expect(cloud.collections.categories.has('cat_burgers')).toBe(false);
    expect(cloud.collections.categories.has('CAT_BBQ')).toBe(false);

    // Device B polls Firestore -> BOTH deleted categories disappear on Device B
    activeStore = deviceB;
    vi.resetModules();
    const syncB2 = await loadSyncWithToken();
    await syncB2.syncNow();

    expect(deviceB.categories.has('cat_burgers')).toBe(false);
    expect(deviceB.categories.has('CAT_BBQ')).toBe(false);
    expect(deviceB.categories.has('cat_pizza')).toBe(true);
  });

  it('prunes local-only default categories on Device B even when they were never in Device B snapshot', async () => {
    const cloud = createMockCloud();
    vi.stubGlobal('fetch', cloud.fetchMock);
    cloud.collections.categories.set('CAT_CUSTOM', {
      name: 'projects/test-proj/databases/(default)/documents/categories/CAT_CUSTOM',
      fields: { id: { stringValue: 'CAT_CUSTOM' }, name: { stringValue: 'Karahi' } },
      updateTime: '2026-11-21T09:00:00Z',
    });

    const deviceB = createDeviceStore();
    activeStore = deviceB;
    const auth = await import('../src/lib/auth');
    await auth.ensureDefaultCategories();
    deviceB.categories.set('CAT_CUSTOM', { id: 'CAT_CUSTOM', name: 'Karahi' });
    deviceB.settings.set('sync.snapshot', {
      key: 'sync.snapshot',
      value: JSON.stringify({ categories: { CAT_CUSTOM: '2026-11-21T09:00:00Z' } }),
    });

    const syncB = await loadSyncWithToken();
    await syncB.syncNow();

    expect([...deviceB.categories.keys()]).toEqual(['CAT_CUSTOM']);
  });

  it('does not resurrect default categories on reload after all categories are deleted', async () => {
    const auth = await import('../src/lib/auth');
    await auth.ensureDefaultCategories();
    expect(activeStore.categories.size).toBe(6);

    activeStore.categories.clear();
    await auth.ensureDefaultCategories();
    expect(activeStore.categories.size).toBe(0);
  });

  it('queues offline deletes in sync.outbox and flushes them when reconnected without resurrecting', async () => {
    const cloud = createMockCloud();
    vi.stubGlobal('fetch', cloud.fetchMock);
    cloud.collections.categories.set('CAT_1', {
      name: 'projects/test-proj/databases/(default)/documents/categories/CAT_1',
      fields: { id: { stringValue: 'CAT_1' }, name: { stringValue: 'Drinks' } },
      updateTime: '2026-11-21T09:00:00Z',
    });

    const sync = await loadSyncWithToken();
    await sync.syncNow();
    expect(activeStore.categories.has('CAT_1')).toBe(true);

    vi.stubGlobal('navigator', { onLine: false });
    activeStore.categories.delete('CAT_1');
    await sync.pushCategory('CAT_1');

    expect(cloud.collections.categories.has('CAT_1')).toBe(true);
    const outboxRaw = activeStore.settings.get('sync.outbox')?.value;
    expect(JSON.parse(outboxRaw!).deletes.categories).toEqual(['CAT_1']);

    vi.stubGlobal('navigator', { onLine: true });
    await sync.syncNow();

    expect(cloud.collections.categories.has('CAT_1')).toBe(false);
    expect(activeStore.categories.has('CAT_1')).toBe(false);
    expect(sync.getSyncStatus().state).toBe('idle');
  });

  it('surfaces Firestore 403 delete failures instead of masking them as idle when GET succeeds', async () => {
    const cloud = createMockCloud();
    vi.stubGlobal('fetch', cloud.fetchMock);
    cloud.collections.categories.set('CAT_1', {
      name: 'projects/test-proj/databases/(default)/documents/categories/CAT_1',
      fields: { id: { stringValue: 'CAT_1' }, name: { stringValue: 'Pizza' } },
      updateTime: '2026-11-21T09:00:00Z',
    });

    const sync = await loadSyncWithToken();
    await sync.syncNow();

    cloud.setFailDeletes(403);
    activeStore.categories.delete('CAT_1');
    await sync.pushCategory('CAT_1');
    await sync.syncNow();

    expect(sync.getSyncStatus().state).toBe('error');
    expect(sync.getSyncStatus().error).toContain('403');
    expect(activeStore.categories.has('CAT_1')).toBe(false);
  });

  it('never wipes local categories when Firestore GET fails during a network outage', async () => {
    const cloud = createMockCloud();
    vi.stubGlobal('fetch', cloud.fetchMock);

    activeStore.categories.set('CAT_1', { id: 'CAT_1', name: 'Burgers' });
    activeStore.settings.set('sync.snapshot', {
      key: 'sync.snapshot',
      value: JSON.stringify({ categories: { CAT_1: '2026-11-21T09:00:00Z' } }),
    });

    cloud.setFailGets(true);
    const sync = await loadSyncWithToken();
    await sync.syncNow();

    expect(activeStore.categories.has('CAT_1')).toBe(true);
    expect(sync.getSyncStatus().state).toBe('error');
  });

  it('keeps cloud sync token intact when token refresh fails due to transient network error', async () => {
    const cloud = createMockCloud();
    cloud.setFailRefresh(true);
    vi.stubGlobal('fetch', cloud.fetchMock);

    const sync = await loadSyncWithToken(Date.now() - 10_000);
    await sync.syncNow();

    expect(sync.isSyncEnabled()).toBe(true);
    expect(sync.getSyncStatus().state).toBe('error');
  });
});

describe('live multi-device operational sync (held orders, sale updates, shift settings)', () => {
  it('syncs held orders / table occupancy and KDS status across Device A and Device B', async () => {
    const cloud = createMockCloud();
    vi.stubGlobal('fetch', cloud.fetchMock);

    const deviceA = createDeviceStore();
    deviceA.heldOrders.set(1, {
      id: 1,
      timestamp: '2026-11-21T10:00:00Z',
      serverUser: 'waiter',
      orderType: 'DINE_IN',
      tableNumber: 'T4',
      kitchenStatus: 'PREPARING',
      items: [{ id: 'm1', menuItemId: 'm1', name: 'Zinger', price: 650, qty: 1 }],
      subtotal: 650,
      discountPercent: 0,
      discountAmount: 0,
      deliveryCharge: 0,
      packingCharge: 0,
      taxPercent: 0,
      taxAmount: 0,
      otherCharge: 0,
      total: 650,
    });
    activeStore = deviceA;
    const syncA = await loadSyncWithToken();
    await syncA.syncNow();
    expect(cloud.collections.heldOrders.has('1')).toBe(true);

    // Device B (counter / KDS) pulls held order #1 on Table T4
    const deviceB = createDeviceStore();
    activeStore = deviceB;
    vi.resetModules();
    const syncB = await loadSyncWithToken();
    await syncB.syncNow();
    expect(deviceB.heldOrders.get(1)?.tableNumber).toBe('T4');
    expect(deviceB.heldOrders.get(1)?.kitchenStatus).toBe('PREPARING');

    // Device B marks held order READY and pushes via sync
    deviceB.heldOrders.set(1, { ...deviceB.heldOrders.get(1), kitchenStatus: 'READY' });
    await syncB.syncNow();
    // Simulate direct pushSetting / outbox or direct mutation + cloud updateTime bump
    const curDoc = cloud.collections.heldOrders.get('1')!;
    cloud.collections.heldOrders.set('1', {
      ...curDoc,
      fields: {
        ...curDoc.fields,
        kitchenStatus: { stringValue: 'READY' },
      },
      updateTime: '2026-11-21T10:05:00Z',
    });

    activeStore = deviceA;
    vi.resetModules();
    const syncA2 = await loadSyncWithToken();
    await syncA2.syncNow();
    expect(deviceA.heldOrders.get(1)?.kitchenStatus).toBe('READY');
  });

  it('updates synced sales across devices (KDS status, refunds, voids) while keeping offline unsynced sales intact', async () => {
    const cloud = createMockCloud();
    vi.stubGlobal('fetch', cloud.fetchMock);

    const deviceA = createDeviceStore();
    activeStore = deviceA;
    deviceA.sales.set(1, {
      id: 1,
      timestamp: '2026-11-21T10:00:00Z',
      orderType: 'DINE_IN',
      tableNumber: 'T2',
      kitchenStatus: 'PREPARING',
      serverUser: 'cashier',
      items: [{ id: 'm1', menuItemId: 'm1', name: 'Burger', price: 500, qty: 1 }],
      subtotal: 500,
      discountPercent: 0,
      discountAmount: 0,
      deliveryCharge: 0,
      packingCharge: 0,
      taxPercent: 0,
      taxAmount: 0,
      otherCharge: 0,
      total: 500,
      payments: [{ method: 'Cash', amount: 500, cashGiven: 500, change: 0 }],
      totalReceived: 500,
      totalChange: 0,
    });

    const syncA = await loadSyncWithToken();
    await syncA.pushSale(1);
    const assignedCloudId = deviceA.sales.get(1)?.cloudId;
    expect(assignedCloudId).toBe('CLOUD_1');

    // Device B pulls the sale + also has its own offline unsynced sale (no cloudId)
    const deviceB = createDeviceStore();
    deviceB.sales.set(99, {
      id: 99,
      timestamp: '2026-11-21T10:01:00Z',
      orderType: 'TAKEAWAY',
      serverUser: 'cashier',
      items: [],
      subtotal: 300,
      discountPercent: 0,
      discountAmount: 0,
      deliveryCharge: 0,
      packingCharge: 0,
      taxPercent: 0,
      taxAmount: 0,
      otherCharge: 0,
      total: 300,
      payments: [{ method: 'Card', amount: 300 }],
      totalReceived: 300,
      totalChange: 0,
    });
    activeStore = deviceB;
    vi.resetModules();
    const syncB = await loadSyncWithToken();
    await syncB.syncNow();
    expect([...deviceB.sales.values()].some((s) => s.cloudId === 'CLOUD_1')).toBe(true);
    expect(deviceB.sales.has(99)).toBe(true);

    // Device A refunds / updates Sale #1 and pushes PATCH
    activeStore = deviceA;
    vi.resetModules();
    const syncA2 = await loadSyncWithToken();
    deviceA.sales.set(1, {
      ...deviceA.sales.get(1),
      kitchenStatus: 'SERVED',
      refundStatus: 'FULL',
      refundedAmount: 500,
      updatedAt: '2026-11-21T10:02:00Z',
    });
    await syncA2.pushSale(1);

    // Device B sees refund & SERVED status, while unsynced sale #99 remains untouched
    activeStore = deviceB;
    vi.resetModules();
    const syncB2 = await loadSyncWithToken();
    await syncB2.syncNow();
    const syncedOnB = [...deviceB.sales.values()].find((s) => s.cloudId === 'CLOUD_1');
    expect(syncedOnB?.kitchenStatus).toBe('SERVED');
    expect(syncedOnB?.refundStatus).toBe('FULL');
    expect(syncedOnB?.refundedAmount).toBe(500);
    expect(deviceB.sales.has(99)).toBe(true);

    // Device A soft-voids Sale #1 -> Device B preserves Sale #1 as voided:true and keeps #99
    activeStore = deviceA;
    vi.resetModules();
    const syncA3 = await loadSyncWithToken();
    deviceA.sales.set(1, { ...deviceA.sales.get(1), voided: true, voidReason: 'VOIDED' });
    await syncA3.deleteSale('CLOUD_1');

    activeStore = deviceB;
    vi.resetModules();
    const syncB3 = await loadSyncWithToken();
    await syncB3.syncNow();
    const voidedOnB = [...deviceB.sales.values()].find((s) => s.cloudId === 'CLOUD_1');
    expect(voidedOnB).toBeDefined();
    expect(voidedOnB?.voided).toBe(true);
    expect(deviceB.sales.has(99)).toBe(true);
    expect(cloud.collections.sales.has('CLOUD_1')).toBe(true);
  });

  it('syncs shared shop settings (opening cash, blind shift reports) and deletes across devices', async () => {
    const cloud = createMockCloud();
    vi.stubGlobal('fetch', cloud.fetchMock);

    const deviceA = createDeviceStore();
    activeStore = deviceA;
    const syncA = await loadSyncWithToken();
    deviceA.settings.set('shiftOpeningCash', { key: 'shiftOpeningCash', value: '5000' });
    await syncA.pushSetting('shiftOpeningCash');
    expect(cloud.collections.tableOrders.has('setting_shiftOpeningCash')).toBe(true);

    const deviceB = createDeviceStore();
    activeStore = deviceB;
    vi.resetModules();
    const syncB = await loadSyncWithToken();
    await syncB.syncNow();
    expect(deviceB.settings.get('shiftOpeningCash')?.value).toBe('5000');

    // Blind shift close on Device A deletes shiftOpeningCash and writes closedShiftReports
    activeStore = deviceA;
    vi.resetModules();
    const syncA2 = await loadSyncWithToken();
    deviceA.settings.delete('shiftOpeningCash');
    deviceA.settings.set('closedShiftReports', {
      key: 'closedShiftReports',
      value: JSON.stringify([{ id: 'SHIFT_1', closedBy: 'cashier', countedCash: 4800, expectedDrawerCash: 5000, variance: -200 }]),
    });
    await syncA2.pushSetting('shiftOpeningCash');
    await syncA2.pushSetting('closedShiftReports');

    activeStore = deviceB;
    vi.resetModules();
    const syncB2 = await loadSyncWithToken();
    await syncB2.syncNow();
    expect(deviceB.settings.has('shiftOpeningCash')).toBe(false);
    const reports = JSON.parse(deviceB.settings.get('closedShiftReports')?.value);
    expect(reports[0]).toMatchObject({ id: 'SHIFT_1', closedBy: 'cashier', variance: -200 });
  });
});

describe('Firestore 429 quota protection & incremental/manifest sync efficiency', () => {
  it('trips 429 circuit breaker immediately, makes zero requests during cooldown, and recovers on manual probe', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-11-23T12:00:00Z'));
      const cloud = createMockCloud();
      vi.stubGlobal('fetch', cloud.fetchMock);
      cloud.setFail429({ retryAfter: '45' });

      const sync = await loadSyncWithToken();
      await sync.syncNow({ mode: 'poll' });

      // Aborted on the very first 429 without storming all 18 collections
      expect(cloud.requests.length).toBe(1);
      expect(sync.isRateLimited()).toBe(true);
      expect(sync.getSyncStatus()).toMatchObject({
        state: 'error',
        rateLimited: true,
        retryAt: Date.now() + 45_000,
      });

      // Calls during cooldown issue zero network requests
      cloud.clearRequests();
      await sync.syncNow({ mode: 'poll' });
      expect(cloud.requests.length).toBe(0);

      // Advance > 5s and run manual probe once quota is healthy again
      vi.setSystemTime(new Date('2026-11-23T12:00:06Z'));
      cloud.setFail429(null);
      await sync.syncNow({ mode: 'poll', manual: true });

      expect(sync.isRateLimited()).toBe(false);
      expect(sync.getSyncStatus()).toMatchObject({
        state: 'idle',
        rateLimited: false,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses <= 2 reads in idle poll mode and never storms all 18 collections', async () => {
    const cloud = createMockCloud();
    vi.stubGlobal('fetch', cloud.fetchMock);

    const deviceA = createDeviceStore();
    deviceA.categories.set('cat_1', { id: 'cat_1', name: 'Burgers' });
    activeStore = deviceA;
    const syncA = await loadSyncWithToken();
    await syncA.syncNow({ mode: 'full' });

    cloud.clearRequests();
    await syncA.syncNow({ mode: 'poll' });

    expect(cloud.requests.length).toBeLessThanOrEqual(2);
    expect(cloud.requests.every((r) => r.path === '/tableOrders/sync_versions_v1')).toBe(true);
  });

  it('pulls ONLY the changed collection via sync_versions_v1 when Device A edits a category', async () => {
    const cloud = createMockCloud();
    vi.stubGlobal('fetch', cloud.fetchMock);

    const deviceA = createDeviceStore();
    deviceA.categories.set('cat_1', { id: 'cat_1', name: 'Burgers' });
    activeStore = deviceA;
    const syncA = await loadSyncWithToken();
    await syncA.syncNow({ mode: 'full' });

    const deviceB = createDeviceStore();
    activeStore = deviceB;
    vi.resetModules();
    const syncB = await loadSyncWithToken();
    await syncB.syncNow({ mode: 'full' });
    expect(deviceB.categories.has('cat_1')).toBe(true);

    // Device A adds CAT_BBQ and flushes version manifest
    activeStore = deviceA;
    vi.resetModules();
    const syncA2 = await loadSyncWithToken();
    deviceA.categories.set('CAT_BBQ', { id: 'CAT_BBQ', name: 'BBQ' });
    await syncA2.pushCategory('CAT_BBQ');
    await syncA2.flushVersionManifest();

    // Device B polls: fetches sync_versions_v1 + ONLY categories
    activeStore = deviceB;
    vi.resetModules();
    const syncB2 = await loadSyncWithToken();
    cloud.clearRequests();
    await syncB2.syncNow({ mode: 'poll' });

    expect(deviceB.categories.has('CAT_BBQ')).toBe(true);
    const paths = cloud.requests.map((r) => r.path);
    expect(paths).toContain('/tableOrders/sync_versions_v1');
    expect(paths).toContain('/categories');
    expect(paths).not.toContain('/menu');
    expect(paths).not.toContain('/inventory');
    expect(paths).not.toContain('/suppliers');
    expect(paths).not.toContain('/expenses');
  });

  it('pulls new sales via incremental :runQuery and deletes voided sales via v_voids without listAll(sales)', async () => {
    const cloud = createMockCloud();
    vi.stubGlobal('fetch', cloud.fetchMock);

    const deviceA = createDeviceStore();
    deviceA.sales.set(1, {
      id: 1,
      timestamp: '2026-11-23T09:00:00Z',
      orderType: 'DINE_IN',
      serverUser: 'cashier',
      items: [],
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
      totalReceived: 500,
      totalChange: 0,
    });
    activeStore = deviceA;
    const syncA = await loadSyncWithToken();
    await syncA.pushSale(1);
    await syncA.flushVersionManifest();

    const deviceB = createDeviceStore();
    activeStore = deviceB;
    vi.resetModules();
    const syncB = await loadSyncWithToken();
    await syncB.syncNow({ mode: 'full' });
    expect([...deviceB.sales.values()].some((s) => s.cloudId === 'CLOUD_1')).toBe(true);

    // Device A records Sale #2
    activeStore = deviceA;
    vi.resetModules();
    const syncA2 = await loadSyncWithToken();
    deviceA.sales.set(2, {
      id: 2,
      timestamp: '2026-11-23T10:00:00Z',
      orderType: 'TAKEAWAY',
      serverUser: 'cashier',
      items: [],
      subtotal: 900,
      discountPercent: 0,
      discountAmount: 0,
      deliveryCharge: 0,
      packingCharge: 0,
      taxPercent: 0,
      taxAmount: 0,
      otherCharge: 0,
      total: 900,
      payments: [{ method: 'Card', amount: 900 }],
      totalReceived: 900,
      totalChange: 0,
    });
    await syncA2.pushSale(2);
    await syncA2.flushVersionManifest();

    // Device B polls: pulls Sale #2 via :runQuery with ZERO GET /sales list reads
    activeStore = deviceB;
    vi.resetModules();
    const syncB2 = await loadSyncWithToken();
    cloud.clearRequests();
    await syncB2.syncNow({ mode: 'poll' });

    expect([...deviceB.sales.values()].some((s) => s.cloudId === 'CLOUD_2')).toBe(true);
    expect(cloud.requests.some((r) => r.method === 'POST' && r.path === ':runQuery')).toBe(true);
    expect(cloud.requests.some((r) => r.method === 'GET' && r.path === '/sales')).toBe(false);

    // Device A voids Sale #1 -> Device B preserves CLOUD_1 with voided:true via v_voids tombstone (never HTTP DELETE)
    activeStore = deviceA;
    vi.resetModules();
    const syncA3 = await loadSyncWithToken();
    deviceA.sales.set(1, { ...deviceA.sales.get(1), voided: true, voidReason: 'VOIDED' });
    await syncA3.deleteSale('CLOUD_1');

    activeStore = deviceB;
    vi.resetModules();
    const syncB3 = await loadSyncWithToken();
    cloud.clearRequests();
    await syncB3.syncNow({ mode: 'poll' });

    const voidedOnB2 = [...deviceB.sales.values()].find((s) => s.cloudId === 'CLOUD_1');
    expect(voidedOnB2?.voided).toBe(true);
    expect([...deviceB.sales.values()].some((s) => s.cloudId === 'CLOUD_2')).toBe(true);
    expect(cloud.requests.some((r) => r.method === 'DELETE' && r.path.startsWith('/sales'))).toBe(false);
    expect(cloud.requests.some((r) => r.method === 'GET' && r.path === '/sales')).toBe(false);
  });

  it('queries only active onlineOrders and reconciles orders that transition to COMPLETED', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-11-23T12:00:00Z'));
      const cloud = createMockCloud();
      vi.stubGlobal('fetch', cloud.fetchMock);

      cloud.collections.onlineOrders.set('ORDER_PENDING', {
        name: 'projects/test-proj/databases/(default)/documents/onlineOrders/ORDER_PENDING',
        fields: encodeFields({
          status: 'PENDING',
          orderType: 'DELIVERY',
          total: 1200,
          createdAt: '2026-11-23T11:55:00Z',
          customer: { name: 'Ali', phone: '03001112233', address: 'Block B' },
          items: [{ id: 'm1', menuItemId: 'm1', name: 'Zinger', price: 1200, qty: 1 }],
        }),
        updateTime: '2026-11-23T11:55:00Z',
      });
      cloud.collections.onlineOrders.set('ORDER_OLD_DONE', {
        name: 'projects/test-proj/databases/(default)/documents/onlineOrders/ORDER_OLD_DONE',
        fields: encodeFields({
          status: 'COMPLETED',
          orderType: 'DELIVERY',
          total: 500,
          createdAt: '2026-11-20T10:00:00Z',
          customer: { name: 'Old', phone: '03000000000', address: 'Old St' },
          items: [],
        }),
        updateTime: '2026-11-20T10:05:00Z',
      });

      const deviceA = createDeviceStore();
      activeStore = deviceA;
      const sync = await loadSyncWithToken();
      await sync.syncNow({ mode: 'full' });

      expect([...deviceA.onlineOrders.values()].map((o) => o.cloudId)).toEqual(['ORDER_PENDING']);
      expect(cloud.requests.some((r) => r.method === 'GET' && r.path === '/onlineOrders')).toBe(false);

      // Transition ORDER_PENDING to COMPLETED in cloud; after >=25s poll reconciles it with 1 doc GET
      const prev = cloud.collections.onlineOrders.get('ORDER_PENDING')!;
      cloud.collections.onlineOrders.set('ORDER_PENDING', {
        ...prev,
        fields: { ...prev.fields, status: { stringValue: 'COMPLETED' } },
        updateTime: '2026-11-23T12:00:20Z',
      });
      vi.setSystemTime(new Date('2026-11-23T12:00:30Z'));
      cloud.clearRequests();
      await sync.syncNow({ mode: 'poll' });

      const updated = [...deviceA.onlineOrders.values()].find((o) => o.cloudId === 'ORDER_PENDING');
      expect(updated?.status).toBe('COMPLETED');
      expect(cloud.requests.some((r) => r.method === 'GET' && r.path === '/onlineOrders/ORDER_PENDING')).toBe(true);
      expect(cloud.requests.some((r) => r.method === 'GET' && r.path === '/onlineOrders')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('makes zero requests on scheduled polls when document.hidden is true', async () => {
    vi.useFakeTimers();
    try {
      const cloud = createMockCloud();
      vi.stubGlobal('fetch', cloud.fetchMock);
      const docMock = {
        hidden: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      };
      const winMock = {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      };
      vi.stubGlobal('document', docMock);
      vi.stubGlobal('window', winMock);

      const sync = await loadSyncWithToken();
      sync.startSync();
      for (let i = 0; i < 30 && sync.getSyncStatus().state !== 'idle'; i += 1) {
        await vi.advanceTimersByTimeAsync(50);
      }
      expect(sync.getSyncStatus().state).toBe('idle');
      cloud.clearRequests();

      docMock.hidden = true;
      await vi.advanceTimersByTimeAsync(65_000);
      expect(cloud.requests).toEqual([]);

      sync.stopSync();
    } finally {
      vi.useRealTimers();
    }
  });

  it('never hits reserved __.*__ document IDs and surfaces Firestore 400 error details clearly', async () => {
    const cloud = createMockCloud();
    vi.stubGlobal('fetch', cloud.fetchMock);
    const sync = await loadSyncWithToken();

    await sync.syncNow({ mode: 'full' });
    expect(sync.getSyncStatus().state).toBe('idle');
    expect(cloud.requests.some((r) => /\/__[^/]+__/.test(r.path))).toBe(false);

    // If a corrupt/reserved ID were ever pushed directly, Firestore 400 detail is preserved
    activeStore.categories.set('__bad__', { id: '__bad__', name: 'Bad' });
    await sync.pushCategory('__bad__');
    expect(sync.getSyncStatus().state).toBe('error');
    expect(sync.getSyncStatus().error).toContain('Firestore 400');
    expect(sync.getSyncStatus().error).toContain('__.*__');
  });

  it('queues offline OUT_FOR_DELIVERY order updates in sync.outbox, shields them from stale polls, and flushes on reconnect', async () => {
    const cloud = createMockCloud();
    cloud.collections.onlineOrders.set('ORDER_77', {
      name: 'projects/test-proj/databases/(default)/documents/onlineOrders/ORDER_77',
      fields: encodeFields({
        status: 'PREPARING',
        orderType: 'DELIVERY',
        total: 2450,
        saleId: 77,
        createdAt: '2026-11-29T10:00:00Z',
        customer: { name: 'Ali', phone: '03001112233', address: 'Model Town' },
        items: [{ id: 'm1', menuItemId: 'm1', name: 'Grilled Fish', price: 2450, qty: 1 }],
      }),
      updateTime: '2026-11-29T10:00:00Z',
    });

    let failPatchOnce = false;
    const wrappedFetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
      if (failPatchOnce && (init?.method ?? 'GET').toUpperCase() === 'PATCH' && String(input).includes('/onlineOrders/ORDER_77')) {
        return new Response(JSON.stringify({ error: { code: 503, message: 'Temporary outage' } }), { status: 503 });
      }
      return cloud.fetchMock(input, init);
    });
    vi.stubGlobal('fetch', wrappedFetch);

    const sync = await loadSyncWithToken();
    await sync.syncNow({ mode: 'full' });

    const localOrder = [...activeStore.onlineOrders.values()].find((o) => o.cloudId === 'ORDER_77')!;
    expect(localOrder.status).toBe('PREPARING');

    // Device goes offline while delivery is started -> queues in outbox
    vi.stubGlobal('navigator', { onLine: false });
    const dispatchedAt = '2026-11-29T10:12:00.000Z';
    const updatedOrder = {
      ...localOrder,
      status: 'OUT_FOR_DELIVERY' as const,
      dispatchedAt,
      riderName: 'Bilal',
      eta: '20 mins',
    };
    activeStore.onlineOrders.set(localOrder.id, updatedOrder);
    await sync.pushOrder(updatedOrder);

    const outboxBefore = JSON.parse(activeStore.settings.get('sync.outbox')!.value);
    expect(outboxBefore.upserts.onlineOrders).toEqual(['ORDER_77']);
    expect(decodeValue(cloud.collections.onlineOrders.get('ORDER_77')!.fields.status)).toBe('PREPARING');

    // Come online but first PATCH fails -> poll must NOT overwrite local OUT_FOR_DELIVERY with stale PREPARING
    vi.stubGlobal('navigator', { onLine: true });
    failPatchOnce = true;
    await sync.syncNow({ mode: 'poll' });
    expect(activeStore.onlineOrders.get(localOrder.id)?.status).toBe('OUT_FOR_DELIVERY');

    // Next sync succeeds -> PATCH flushes OUT_FOR_DELIVERY, riderName & eta to Firestore and clears outbox
    failPatchOnce = false;
    await sync.syncNow({ mode: 'poll' });

    const cloudFields = cloud.collections.onlineOrders.get('ORDER_77')!.fields;
    expect(decodeValue(cloudFields.status)).toBe('OUT_FOR_DELIVERY');
    expect(decodeValue(cloudFields.out_for_deliveryAt)).toBe(dispatchedAt);
    expect(decodeValue(cloudFields.riderName)).toBe('Bilal');
    expect(decodeValue(cloudFields.eta)).toBe('20 mins');
    const outboxAfter = JSON.parse(activeStore.settings.get('sync.outbox')!.value);
    expect(outboxAfter.upserts.onlineOrders).toEqual([]);
  });

  it('syncs customers append-only across devices without ever deleting local profiles', async () => {
    const cloud = createMockCloud();
    vi.stubGlobal('fetch', cloud.fetchMock);

    const deviceA = createDeviceStore();
    deviceA.customers.set('03092612601', {
      id: '03092612601',
      phone: '03092612601',
      name: 'Ahsan Sab',
      totalOrders: 4,
      totalSpent: 6400,
      loyaltyPoints: 64,
      lastVisit: '2026-11-29T12:00:00.000Z',
      createdAt: '2026-01-01T10:00:00.000Z',
      updatedAt: '2026-11-29T12:00:00.000Z',
    });
    activeStore = deviceA;
    const syncA = await loadSyncWithToken();
    await syncA.pushCustomer('03092612601');
    await syncA.flushVersionManifest();
    expect(cloud.collections.customers.has('03092612601')).toBe(true);

    // Device B already has a local-only customer that must NEVER be pruned even if absent from cloud
    const deviceB = createDeviceStore();
    deviceB.customers.set('03009998877', {
      id: '03009998877',
      phone: '03009998877',
      name: 'Local VIP',
      totalOrders: 2,
      totalSpent: 2000,
      loyaltyPoints: 20,
      createdAt: '2026-02-01T10:00:00.000Z',
      updatedAt: '2026-11-28T10:00:00.000Z',
    });
    activeStore = deviceB;
    vi.resetModules();
    const syncB = await loadSyncWithToken();
    await syncB.syncNow({ mode: 'full' });

    expect(deviceB.customers.get('03092612601')?.name).toBe('Ahsan Sab');
    expect(deviceB.customers.get('03092612601')?.totalOrders).toBe(4);
    expect(deviceB.customers.get('03009998877')?.name).toBe('Local VIP');
    expect(cloud.collections.customers.has('03009998877')).toBe(true);
    expect(cloud.requests.some((r) => r.method === 'DELETE' && r.path.startsWith('/customers'))).toBe(false);
  });

  it('syncFullHistory pulls paginated sales and customers preserving cross-device orderNumber and shiftId', async () => {
    const cloud = createMockCloud();
    const docPage1 = {
      name: 'projects/test-proj/databases/(default)/documents/sales/CLOUD_OLD_1',
      fields: encodeFields({
        localId: 104,
        orderNumber: 'HBR-104',
        shiftId: 'SHIFT_2025_01',
        orderType: 'DELIVERY',
        serverUser: 'cashier',
        total: 1850,
        subtotal: 1850,
        discountPercent: 0,
        discountAmount: 0,
        deliveryCharge: 0,
        packingCharge: 0,
        taxPercent: 0,
        taxAmount: 0,
        otherCharge: 0,
        payments: [{ method: 'Cash', amount: 1850 }],
        totalReceived: 1850,
        totalChange: 0,
        deliveryInfo: { name: 'Bilal', phone: '+92 309 2612601', address: 'Phase 5' },
        items: [{ id: 'm1', menuItemId: 'm1', name: 'Zinger', price: 1850, qty: 1 }],
        createdAt: '2025-05-10T18:00:00.000Z',
        updatedAt: '2025-05-10T18:00:00.000Z',
      }),
      updateTime: '2025-05-10T18:00:00.000Z',
    };
    const docPage2 = {
      name: 'projects/test-proj/databases/(default)/documents/sales/CLOUD_OLD_2',
      fields: encodeFields({
        localId: 205,
        orderNumber: 'HBR-205',
        shiftId: 'SHIFT_2026_02',
        orderType: 'TAKEAWAY',
        serverUser: 'owner',
        total: 900,
        subtotal: 900,
        discountPercent: 0,
        discountAmount: 0,
        deliveryCharge: 0,
        packingCharge: 0,
        taxPercent: 0,
        taxAmount: 0,
        otherCharge: 0,
        payments: [{ method: 'Cash', amount: 900 }],
        totalReceived: 900,
        totalChange: 0,
        items: [],
        createdAt: '2026-02-14T19:00:00.000Z',
        updatedAt: '2026-02-14T19:00:00.000Z',
      }),
      updateTime: '2026-02-14T19:00:00.000Z',
    };

    const paginatedFetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const urlStr = String(input);
      if (urlStr.includes('/sales?') && (!init?.method || init.method === 'GET')) {
        const parsed = new URL(urlStr);
        const token = parsed.searchParams.get('pageToken');
        if (!token) {
          return new Response(JSON.stringify({ documents: [docPage1], nextPageToken: 'PAGE_2' }), { status: 200 });
        }
        return new Response(JSON.stringify({ documents: [docPage2] }), { status: 200 });
      }
      return cloud.fetchMock(input, init);
    });
    vi.stubGlobal('fetch', paginatedFetch);

    activeStore = createDeviceStore();
    const sync = await loadSyncWithToken();
    const result = await sync.syncFullHistory();

    expect(result.ok).toBe(true);
    expect(result.salesPulled).toBe(2);
    const pulled = [...activeStore.sales.values()];
    const order104 = pulled.find((s) => s.orderNumber === 'HBR-104');
    const order205 = pulled.find((s) => s.orderNumber === 'HBR-205');
    expect(order104?.localId).toBe(104);
    expect(order104?.shiftId).toBe('SHIFT_2025_01');
    expect(order205?.localId).toBe(205);
    expect(order205?.shiftId).toBe('SHIFT_2026_02');
    // Also backfilled customer via normalizePhone('+92 309 2612601') -> '923092612601'
    expect(activeStore.customers.has('923092612601')).toBe(true);
  });

  it('pulls updated customers incrementally via updatedAt watermark without rescanning the full customers collection', async () => {
    const cloud = createMockCloud();
    vi.stubGlobal('fetch', cloud.fetchMock);

    const deviceA = createDeviceStore();
    deviceA.customers.set('03001112221', {
      id: '03001112221',
      phone: '03001112221',
      name: 'First Customer',
      totalOrders: 1,
      totalSpent: 500,
      loyaltyPoints: 5,
      createdAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-01T10:00:00.000Z',
    });
    activeStore = deviceA;
    const syncA = await loadSyncWithToken();
    await syncA.pushCustomer('03001112221');
    await syncA.flushVersionManifest();

    const deviceB = createDeviceStore();
    activeStore = deviceB;
    vi.resetModules();
    const syncB = await loadSyncWithToken();
    await syncB.syncNow({ mode: 'full' });
    expect(deviceB.customers.has('03001112221')).toBe(true);

    // Device A saves a second customer and bumps the manifest
    activeStore = deviceA;
    vi.resetModules();
    const syncA2 = await loadSyncWithToken();
    deviceA.customers.set('03001112222', {
      id: '03001112222',
      phone: '03001112222',
      name: 'Second Customer',
      totalOrders: 1,
      totalSpent: 750,
      loyaltyPoints: 7,
      createdAt: '2026-12-02T10:00:00.000Z',
      updatedAt: '2026-12-02T10:00:00.000Z',
    });
    await syncA2.pushCustomer('03001112222');
    await syncA2.flushVersionManifest();

    // Device B polls incrementally via updatedAt :runQuery without doing a full GET /customers scan
    activeStore = deviceB;
    vi.resetModules();
    const syncB2 = await loadSyncWithToken();
    cloud.clearRequests();
    await syncB2.syncNow({ mode: 'poll' });

    expect(deviceB.customers.get('03001112222')?.name).toBe('Second Customer');
    expect(cloud.requests.some((r) => r.method === 'POST' && r.path === ':runQuery')).toBe(true);
    expect(cloud.requests.some((r) => r.method === 'GET' && r.path === '/customers')).toBe(false);
  });

  it('caps concurrent bulk pushCustomer writes to <= 3 in flight', async () => {
    const cloud = createMockCloud();
    let inFlight = 0;
    let maxInFlight = 0;

    const delayedFetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase();
      const urlStr = String(input);
      if (method === 'PATCH' && urlStr.includes('/customers/')) {
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise((resolve) => setTimeout(resolve, 15));
        inFlight -= 1;
      }
      return cloud.fetchMock(input, init);
    });
    vi.stubGlobal('fetch', delayedFetch);

    activeStore = createDeviceStore();
    for (let i = 0; i < 10; i++) {
      const phone = `0300555000${i}`;
      activeStore.customers.set(phone, {
        id: phone,
        phone,
        name: `Bulk ${i}`,
        totalOrders: 0,
        totalSpent: 0,
        loyaltyPoints: 0,
        createdAt: '2026-12-13T10:00:00.000Z',
        updatedAt: '2026-12-13T10:00:00.000Z',
      });
    }

    const sync = await loadSyncWithToken();
    await Promise.all(
      [...activeStore.customers.keys()].map((phone) => sync.pushCustomer(phone)),
    );
    await sync.flushVersionManifest();

    expect(cloud.collections.customers.size).toBe(10);
    expect(maxInFlight).toBeGreaterThanOrEqual(1);
    expect(maxInFlight).toBeLessThanOrEqual(3);
  });
});
