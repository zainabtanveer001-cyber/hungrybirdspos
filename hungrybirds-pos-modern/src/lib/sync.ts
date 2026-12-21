import type { Table, Transaction } from 'dexie';
import { db } from './db';
import { configManager } from './config';
import { normalizePhone, reconcileCustomersFromSales } from './customers';
import { getSaleOrderNumber } from './orderSearch';
import {
  buildActiveOnlineOrdersQuery,
  buildIncrementalQuery,
  cloudOrderToLocal,
  cloudSaleToLocal,
  computeBackoffMs,
  computeWatermarkQueryFloor,
  decodeFields,
  decodeValue,
  diffRemoteVersions,
  documentId,
  encodeFields,
  localOrderPatch,
  mergeClosedShiftReports,
  mergeCustomerRecords,
  mergeDeletedClosedShiftIds,
  mergePulledSnapshot,
  mergeSeenVersions,
  parseClosedShiftReportsRaw,
  parseDeletedClosedShiftIds,
  parseSyncVersionsDoc,
  reconcileMirrorCollection,
  toIso,
} from './syncMap';
import type { SyncVersionsMap } from './syncMap';
import type { OnlineOrder, Sale } from './db/types';

// Firestore REST, same reasoning as auth.ts: the `firebase` package broke the
// Vercel/Rolldown build. Using a tiny `tableOrders/sync_versions_v1` manifest +
// incremental `:runQuery` watermarks avoids polling unchanged collections.
const TOKEN_KEY = 'hb.syncToken';
const SNAPSHOT_KEY = 'sync.snapshot';
const OUTBOX_KEY = 'sync.outbox';
const VERSIONS_KEY = 'sync.versions';
const WATERMARKS_KEY = 'sync.watermarks';
const DEVICE_ID_KEY = 'sync.deviceId';
const LOCAL_VOIDS_KEY = 'sync.localVoids';
const DIRTY_COLLECTIONS_KEY = 'sync.dirtyCollections';
const VOID_DIRTY_SENTINEL = '__voids__';
const CATEGORIES_INITIALIZED_KEY = 'categoriesInitialized';
const SETTING_PREFIX = 'setting_';
const SYNC_VERSIONS_DOC_ID = 'sync_versions_v1';

const LEADER_KEY = 'hb.syncLeader';
const LEADER_TTL_MS = 25_000;

const ACTIVE_POLL_MS = 10_000;
const IDLE_POLL_MS = 30_000;
const IDLE_AFTER_MS = 2 * 60_000;
const ONLINE_ORDERS_MIN_INTERVAL_MS = 30_000;
const IDLE_ONLINE_ORDERS_MIN_INTERVAL_MS = 120_000;
const WAKE_MIN_INTERVAL_MS = 5_000;
const FAST_MANIFEST_DEBOUNCE_MS = 250;
const MANIFEST_DEBOUNCE_MS = 2_000;
const FAST_MANIFEST_COLLECTIONS = new Set(['sales', 'tableOrders']);
const SERVER_CLOCK_SKEW_TOLERANCE_MS = 5 * 60_000;
const INCREMENTAL_OVERLAP_MS = 10 * 60_000;
const PULL_CONCURRENCY = 3;
const OUTBOX_CONCURRENCY = 2;
const MAX_ACTIVE_PUSHES = 3;
const MAX_LOCAL_VOIDS = 30;
const MAX_SYNCED_IMAGE_BYTES = 700 * 1024;

const STRING_MIRROR_COLLECTIONS = ['categories', 'menu', 'inventory', 'suppliers'] as const;
const NUMERIC_MIRROR_COLLECTIONS = [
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
] as const;

const NUMERIC_COLLECTION_SET = new Set<string>(NUMERIC_MIRROR_COLLECTIONS);
const MIRROR_COLLECTIONS = [
  ...STRING_MIRROR_COLLECTIONS,
  ...NUMERIC_MIRROR_COLLECTIONS,
] as const;

type MirrorCollection = (typeof MIRROR_COLLECTIONS)[number];
type OutboxCollection = MirrorCollection | 'sales' | 'customers' | 'tableOrders' | 'onlineOrders';

export const SYNCED_SETTING_KEYS = new Set([
  'modifierGroupsLibrary',
  'shiftStartTime',
  'shiftOpeningCash',
  'shiftOpenedBy',
  'shiftStockDeltas',
  'closedShiftReports',
  'deletedClosedShiftIds',
  'closedShiftManualCosts',
  'lowStockThreshold',
  'printerSettings',
  'receiptSettings',
  'ownerPinHash',
  'posFavoriteCards',
  'googleContactsConfig',
]);

const NON_DELETABLE_SETTING_KEYS = new Set([
  'closedShiftReports',
  'deletedClosedShiftIds',
  'shiftStartTime',
]);
const SHIFT_SETTING_KEYS = new Set([
  'closedShiftReports',
  'deletedClosedShiftIds',
  'shiftStartTime',
  'shiftOpeningCash',
  'shiftOpenedBy',
  'shiftStockDeltas',
]);

const TIER1_COLLECTIONS = [
  'categories',
  'menu',
  'inventory',
  'customers',
  'sales',
  'onlineOrders',
  'heldOrders',
  'deliveries',
  'tableOrders',
] as const;

const TIER2_COLLECTIONS = [
  'suppliers',
  'expenses',
  'stockIn',
  'supplierPayments',
  'staff',
  'attendance',
  'leaves',
  'salaryPayments',
  'advancePayments',
  'auditLogs',
] as const;

const ALL_COLLECTIONS = [...TIER1_COLLECTIONS, ...TIER2_COLLECTIONS] as const;

const OUTBOX_COLLECTIONS: OutboxCollection[] = [
  ...MIRROR_COLLECTIONS,
  'sales',
  'customers',
  'tableOrders',
  'onlineOrders',
];

const ACTIVE_ONLINE_STATUS_SET = new Set<string>([
  'PENDING',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
]);

export type SyncState = 'off' | 'idle' | 'syncing' | 'error';
export interface SyncStatus {
  state: SyncState;
  lastSync: number | null;
  error?: string;
  retryAt?: number;
  rateLimited?: boolean;
}

export interface SyncOptions {
  mode?: 'poll' | 'full';
  includeTier2?: boolean;
  collections?: readonly string[];
  manual?: boolean;
  reconcileShift?: boolean;
  salesFloorIso?: string;
}

/* ------------------------------------------------------------------ status */

let status: SyncStatus = { state: 'off', lastSync: null };
const listeners = new Set<() => void>();

let rateLimitUntil = 0;
let rateLimitStreak = 0;
let lastRateLimitAt = 0;
let serverClockOffsetMs = 0;
let serverClockSeen = false;

function recordServerClockFromIso(iso: unknown): void {
  if (typeof iso !== 'string' || !iso) return;
  const serverMs = Date.parse(iso);
  if (!Number.isFinite(serverMs)) return;
  serverClockOffsetMs = serverMs - Date.now();
  serverClockSeen = true;
}

function recordServerClock(res: Response): void {
  const header = res.headers?.get?.('Date') ?? res.headers?.get?.('date');
  if (header) recordServerClockFromIso(header);
}

function serverNowMs(): number {
  return Date.now() + (serverClockSeen ? serverClockOffsetMs : 0);
}

export function isRateLimited(): boolean {
  return Date.now() < rateLimitUntil;
}

function setStatus(patch: Partial<SyncStatus>): void {
  status = { ...status, ...patch };
  for (const listener of listeners) listener();
}

export function subscribeToSync(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getSyncStatus(): SyncStatus {
  return status;
}

export function isSyncEnabled(): boolean {
  return typeof localStorage !== 'undefined' && Boolean(localStorage.getItem(TOKEN_KEY)) && configManager.isConfigured();
}

/* ------------------------------------------------------------- remote guard */

let remoteApplyDepth = 0;

/** Wraps pulled remote IndexedDB writes so Dexie hooks never echo them back to Firestore. */
async function runAsRemoteApply<T>(fn: () => Promise<T>): Promise<T> {
  remoteApplyDepth += 1;
  try {
    return await fn();
  } finally {
    remoteApplyDepth -= 1;
  }
}

/* ------------------------------------------------------------------- token */

/** Caller's cloud id token, refreshed when needed; null when offline/local. */
export function getAccessToken(): Promise<string | null> {
  return accessToken();
}

interface Token {
  idToken: string;
  refreshToken: string;
  expiresAt: number;
}

export function rememberToken(idToken: string, refreshToken?: string, expiresIn?: number): void {
  if (!refreshToken || typeof localStorage === 'undefined') return;
  const token: Token = {
    idToken,
    refreshToken,
    expiresAt: Date.now() + (Number(expiresIn) || 3600) * 1000,
  };
  localStorage.setItem(TOKEN_KEY, JSON.stringify(token));
}

export function forgetToken(): void {
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem(TOKEN_KEY);
  }
  rateLimitUntil = 0;
  rateLimitStreak = 0;
  lastRateLimitAt = 0;
  setStatus({ state: 'off', error: undefined, rateLimited: false, retryAt: undefined });
}

async function accessToken(): Promise<string | null> {
  if (typeof localStorage === 'undefined') return null;
  const raw = localStorage.getItem(TOKEN_KEY);
  if (!raw) return null;
  let token: Token;
  try {
    token = JSON.parse(raw);
  } catch {
    forgetToken();
    return null;
  }
  if (token.expiresAt - 60_000 > Date.now()) return token.idToken;

  const config = await configManager.getConfig();
  if (!config) return null;

  const res = await fetch(`https://securetoken.googleapis.com/v1/token?key=${config.apiKey}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: token.refreshToken }),
    signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  if (!res) {
    setStatus({ state: 'error', rateLimited: false, retryAt: undefined, error: 'Offline — retrying sync' });
    return null;
  }
  if (!res.ok) {
    if (res.status >= 400 && res.status < 500) {
      forgetToken();
    } else {
      setStatus({ state: 'error', rateLimited: false, retryAt: undefined, error: `Auth refresh ${res.status}` });
    }
    return null;
  }
  const next = await res.json();
  rememberToken(next.id_token, next.refresh_token, next.expires_in);
  return next.id_token as string;
}

/* -------------------------------------------------------------------- rest */

async function getBaseUrl(): Promise<string | null> {
  const config = await configManager.getConfig();
  if (!config) return null;
  return `https://firestore.googleapis.com/v1/projects/${config.projectId}/databases/(default)/documents`;
}

function url(path: string, mask: string[] = []): Promise<string | null> {
  return (async () => {
    const config = await configManager.getConfig();
    const base = await getBaseUrl();
    if (!config || !base) return null;
    const query = new URLSearchParams({ key: config.apiKey });
    for (const field of mask) query.append('updateMask.fieldPaths', field);
    return `${base}/${path}?${query}`;
  })();
}

async function rest(
  method: string,
  target: string | Promise<string | null>,
  body?: unknown,
  opts?: { allowNotFound?: boolean; keepalive?: boolean; suppressErrorOn403?: boolean },
): Promise<any | null> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    if (isSyncEnabled()) {
      setStatus({ state: 'error', rateLimited: false, retryAt: undefined, error: 'Offline — queued for sync' });
    }
    return null;
  }
  if (isRateLimited()) return null;

  const token = await accessToken();
  if (!token) return null;
  const resolvedTarget = typeof target === 'string' ? target : await target;
  if (!resolvedTarget) return null;
  try {
    const res = await fetch(resolvedTarget, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      ...(opts?.keepalive ? { keepalive: true } : {}),
      signal: AbortSignal.timeout(12_000),
    });
    recordServerClock(res);
    if (res.status === 404 && opts?.allowNotFound) {
      rateLimitStreak = 0;
      rateLimitUntil = 0;
      return { __notFound: true };
    }
    if (res.status === 403 && opts?.suppressErrorOn403) {
      rateLimitStreak = 0;
      rateLimitUntil = 0;
      return { __forbidden: true };
    }
    if (res.status === 429) {
      rateLimitStreak += 1;
      const backoffMs = computeBackoffMs(rateLimitStreak, res.headers?.get?.('Retry-After'));
      lastRateLimitAt = Date.now();
      rateLimitUntil = lastRateLimitAt + backoffMs;
      const retryLabel = new Date(rateLimitUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setStatus({
        state: 'error',
        rateLimited: true,
        retryAt: rateLimitUntil,
        error: `Firestore quota / rate limit (429) — paused until ${retryLabel}. Local POS keeps working.`,
      });
      return null;
    }
    if (!res.ok) {
      if (res.status === 401) forgetToken();
      const errJson = await res.json().catch(() => null);
      const rawDetail = typeof errJson?.error?.message === 'string' ? errJson.error.message.trim() : '';
      const shortDetail = rawDetail.length > 140 ? `${rawDetail.slice(0, 140)}...` : rawDetail;
      if (shortDetail) {
        console.warn(`Firestore ${res.status} (${method}): ${shortDetail}`);
      }
      setStatus({
        state: 'error',
        rateLimited: false,
        retryAt: undefined,
        error: shortDetail ? `Firestore ${res.status}: ${shortDetail}` : `Firestore ${res.status}`,
      });
      return null;
    }
    rateLimitStreak = 0;
    rateLimitUntil = 0;
    return res.status === 204 ? {} : await res.json();
  } catch (err) {
    setStatus({
      state: 'error',
      rateLimited: false,
      retryAt: undefined,
      error: err instanceof Error ? err.message : 'network error',
    });
    return null;
  }
}

/** Authenticated Firestore REST call for one-off writes outside the sync queue. */
export function restWrite(method: string, target: string, body?: unknown): Promise<any | null> {
  return rest(method, target, body);
}

/* ----------------------------------------------------- concurrency helper */

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (!items.length) return;
  let index = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (!isRateLimited()) {
        const current = index;
        if (current >= items.length) break;
        index += 1;
        await worker(items[current]);
      }
    }),
  );
}

/* -------------------------------------------- snapshot / outbox / metadata */

type Snapshot = Record<string, Record<string, string>>;
type Watermarks = Record<string, string>;

interface SyncOutbox {
  upserts: Record<string, string[]>;
  deletes: Record<string, string[]>;
}

const EMPTY_OUTBOX = (): SyncOutbox => ({ upserts: {}, deletes: {} });

async function readSnapshot(): Promise<Snapshot> {
  const setting = await db.settings.get(SNAPSHOT_KEY);
  if (!setting) return {};
  try {
    return JSON.parse(setting.value) as Snapshot;
  } catch {
    return {};
  }
}

async function writeSnapshot(next: Snapshot): Promise<void> {
  await db.settings.put({ key: SNAPSHOT_KEY, value: JSON.stringify(next) });
}

let snapshot: Snapshot | null = null;

async function getSnapshot(): Promise<Snapshot> {
  snapshot ??= await readSnapshot();
  return snapshot;
}

async function readOutbox(): Promise<SyncOutbox> {
  const setting = await db.settings.get(OUTBOX_KEY);
  if (!setting) return EMPTY_OUTBOX();
  try {
    const parsed = JSON.parse(setting.value) as Partial<SyncOutbox>;
    return {
      upserts: parsed.upserts ?? {},
      deletes: parsed.deletes ?? {},
    };
  } catch {
    return EMPTY_OUTBOX();
  }
}

let outboxCache: SyncOutbox | null = null;

async function getOutbox(): Promise<SyncOutbox> {
  outboxCache ??= await readOutbox();
  return outboxCache;
}

async function writeOutbox(next: SyncOutbox): Promise<void> {
  outboxCache = next;
  await db.settings.put({ key: OUTBOX_KEY, value: JSON.stringify(next) });
}

function hasPendingOutbox(box: SyncOutbox): boolean {
  return OUTBOX_COLLECTIONS.some(
    (c) => (box.deletes[c]?.length ?? 0) > 0 || (box.upserts[c]?.length ?? 0) > 0,
  );
}

async function markOutbox(collection: OutboxCollection, id: string, kind: 'upsert' | 'delete'): Promise<void> {
  await getOutbox();
  const box = outboxCache ?? EMPTY_OUTBOX();
  const up = new Set(box.upserts[collection] ?? []);
  const del = new Set(box.deletes[collection] ?? []);
  if (kind === 'upsert') {
    up.add(id);
    del.delete(id);
  } else {
    del.add(id);
    up.delete(id);
  }
  await writeOutbox({
    upserts: { ...box.upserts, [collection]: [...up] },
    deletes: { ...box.deletes, [collection]: [...del] },
  });
}

async function clearOutbox(collection: OutboxCollection, id: string, kind: 'upsert' | 'delete'): Promise<void> {
  await getOutbox();
  const box = outboxCache ?? EMPTY_OUTBOX();
  const list = (kind === 'upsert' ? box.upserts[collection] : box.deletes[collection]) ?? [];
  if (!list.includes(id)) return;
  const filtered = list.filter((entry) => entry !== id);
  await writeOutbox(
    kind === 'upsert'
      ? { ...box, upserts: { ...box.upserts, [collection]: filtered } }
      : { ...box, deletes: { ...box.deletes, [collection]: filtered } },
  );
}

let seenVersionsCache: SyncVersionsMap | null = null;

async function getSeenVersions(): Promise<SyncVersionsMap> {
  if (seenVersionsCache) return seenVersionsCache;
  const row = await db.settings.get(VERSIONS_KEY);
  if (!row) {
    seenVersionsCache = {};
    return seenVersionsCache;
  }
  try {
    seenVersionsCache = JSON.parse(row.value) as SyncVersionsMap;
  } catch {
    seenVersionsCache = {};
  }
  return seenVersionsCache;
}

async function writeSeenVersions(next: SyncVersionsMap): Promise<void> {
  seenVersionsCache = next;
  await db.settings.put({ key: VERSIONS_KEY, value: JSON.stringify(next) });
}

let watermarksCache: Watermarks | null = null;

async function getWatermarks(): Promise<Watermarks> {
  if (watermarksCache) return watermarksCache;
  const row = await db.settings.get(WATERMARKS_KEY);
  if (!row) {
    watermarksCache = {};
    return watermarksCache;
  }
  try {
    watermarksCache = JSON.parse(row.value) as Watermarks;
  } catch {
    watermarksCache = {};
  }
  return watermarksCache;
}

async function writeWatermarks(next: Watermarks): Promise<void> {
  watermarksCache = next;
  await db.settings.put({ key: WATERMARKS_KEY, value: JSON.stringify(next) });
}

let deviceIdCache: string | null = null;

async function getDeviceId(): Promise<string> {
  if (deviceIdCache) return deviceIdCache;
  const row = await db.settings.get(DEVICE_ID_KEY);
  if (typeof row?.value === 'string' && /^d_[a-z0-9]{6,16}$/.test(row.value)) {
    deviceIdCache = row.value;
    return deviceIdCache;
  }
  const random = Math.random().toString(36).slice(2, 10).padEnd(8, '0').slice(0, 8);
  const nextId = `d_${random}`;
  deviceIdCache = nextId;
  await db.settings.put({ key: DEVICE_ID_KEY, value: nextId });
  return nextId;
}

async function readLocalVoids(): Promise<string[]> {
  const row = await db.settings.get(LOCAL_VOIDS_KEY);
  if (!row) return [];
  try {
    const parsed = JSON.parse(row.value);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

async function recordLocalVoid(cloudId: string): Promise<void> {
  const existing = await readLocalVoids();
  const deduped = [...existing.filter((id) => id !== cloudId), cloudId].slice(-MAX_LOCAL_VOIDS);
  await db.settings.put({ key: LOCAL_VOIDS_KEY, value: JSON.stringify(deduped) });
}

/* --------------------------------------------------------- version manifest */

let versionSeq = 0;
let lastActivityAt = Date.now();
const pendingDirtyCollections = new Set<string>();
let pendingVoidManifestFlush = false;
let dirtyCollectionsLoaded = false;
let dirtyPersistChain: Promise<void> = Promise.resolve();
let manifestTimer: ReturnType<typeof setTimeout> | null = null;
let manifestTimerDelayMs = 0;
let manifestInFlight: Promise<void> | null = null;
const appliedVoidIds = new Set<string>();

async function loadPendingDirty(): Promise<void> {
  if (dirtyCollectionsLoaded) return;
  dirtyCollectionsLoaded = true;
  if (typeof db.settings?.get !== 'function') return;
  const row = await db.settings.get(DIRTY_COLLECTIONS_KEY).catch(() => undefined);
  if (!row?.value) return;
  try {
    const parsed = JSON.parse(String(row.value));
    if (!Array.isArray(parsed)) return;
    for (const item of parsed) {
      if (item === VOID_DIRTY_SENTINEL) pendingVoidManifestFlush = true;
      else if (typeof item === 'string' && item) pendingDirtyCollections.add(item);
    }
  } catch {
    // Ignore malformed persisted dirty list.
  }
}

function persistPendingDirty(): Promise<void> {
  dirtyPersistChain = dirtyPersistChain
    .catch(() => undefined)
    .then(async () => {
      if (typeof db.settings?.put !== 'function') return;
      const items = [...pendingDirtyCollections];
      if (pendingVoidManifestFlush) items.push(VOID_DIRTY_SENTINEL);
      if (items.length === 0) {
        if (typeof db.settings.delete === 'function') {
          await db.settings.delete(DIRTY_COLLECTIONS_KEY).catch(() => {});
        } else {
          await db.settings.put({ key: DIRTY_COLLECTIONS_KEY, value: '[]' }).catch(() => {});
        }
        return;
      }
      await db.settings.put({ key: DIRTY_COLLECTIONS_KEY, value: JSON.stringify(items) }).catch(() => {});
    });
  return dirtyPersistChain;
}

function markCollectionDirty(collection: string): void {
  pendingDirtyCollections.add(collection);
  lastActivityAt = Date.now();
  void persistPendingDirty();
  if (!isSyncEnabled()) return;
  const desiredDelay = FAST_MANIFEST_COLLECTIONS.has(collection)
    ? FAST_MANIFEST_DEBOUNCE_MS
    : MANIFEST_DEBOUNCE_MS;
  if (manifestTimer && desiredDelay < manifestTimerDelayMs) {
    clearTimeout(manifestTimer);
    manifestTimer = null;
  }
  if (!manifestTimer) {
    manifestTimerDelayMs = desiredDelay;
    manifestTimer = setTimeout(() => {
      manifestTimer = null;
      manifestTimerDelayMs = 0;
      void flushVersionManifest();
    }, desiredDelay);
  }
}

async function runFlushVersionManifest(opts?: { keepalive?: boolean }): Promise<void> {
  if (manifestTimer) {
    clearTimeout(manifestTimer);
    manifestTimer = null;
    manifestTimerDelayMs = 0;
  }
  await loadPendingDirty();
  if ((pendingDirtyCollections.size === 0 && !pendingVoidManifestFlush) || !isSyncEnabled() || isRateLimited()) {
    return;
  }

  const dirty = [...pendingDirtyCollections];
  const includeVoids = pendingVoidManifestFlush;
  pendingDirtyCollections.clear();
  pendingVoidManifestFlush = false;

  const deviceId = await getDeviceId();
  const stamp = `${Date.now()}_${++versionSeq}`;
  const maskSet = new Set(dirty.map((col) => `c_${col}.${deviceId}`));
  const fields: Record<string, unknown> = {};

  for (const col of dirty) {
    fields[`c_${col}`] = { [deviceId]: stamp };
  }

  if (includeVoids) {
    const voids = await readLocalVoids();
    maskSet.add(`v_voids.${deviceId}`);
    maskSet.add(`c_sales.${deviceId}`);
    fields.v_voids = { [deviceId]: JSON.stringify(voids) };
    fields.c_sales = { [deviceId]: stamp };
  }

  const res = await rest(
    'PATCH',
    url(`tableOrders/${SYNC_VERSIONS_DOC_ID}`, [...maskSet]),
    { fields: encodeFields(fields) },
    opts?.keepalive ? { keepalive: true } : undefined,
  );

  if (res === null) {
    for (const col of dirty) pendingDirtyCollections.add(col);
    if (includeVoids) pendingVoidManifestFlush = true;
  }
  await persistPendingDirty();
}

/** Publishes pending per-collection device version stamps to `tableOrders/sync_versions_v1`. */
export function flushVersionManifest(opts?: { keepalive?: boolean }): Promise<void> {
  if (manifestInFlight) {
    return manifestInFlight.then(() => {
      if (pendingDirtyCollections.size > 0 || pendingVoidManifestFlush) {
        return flushVersionManifest(opts);
      }
    });
  }
  manifestInFlight = runFlushVersionManifest(opts).finally(() => {
    manifestInFlight = null;
  });
  return manifestInFlight;
}

async function fetchSyncVersions(): Promise<{ collections: SyncVersionsMap; voidedSaleIds: string[] } | null> {
  const doc = await rest('GET', url(`tableOrders/${SYNC_VERSIONS_DOC_ID}`), undefined, { allowNotFound: true });
  if (doc === null) return null;
  if (doc.__notFound) return { collections: {}, voidedSaleIds: [] };
  return parseSyncVersionsDoc(doc);
}

/* ---------------------------------------------------------- table helpers */

function mirrorTable(collection: MirrorCollection): Table<any, any> | undefined {
  return (db as unknown as Record<string, Table<any, any> | undefined>)[collection];
}

function isMirrorCollection(collection: string): collection is MirrorCollection {
  return (MIRROR_COLLECTIONS as readonly string[]).includes(collection);
}

function isNumericCollection(collection: MirrorCollection): boolean {
  return NUMERIC_COLLECTION_SET.has(collection);
}

function isSyncedSettingDocId(docId: string): boolean {
  return docId.startsWith(SETTING_PREFIX) && SYNCED_SETTING_KEYS.has(docId.slice(SETTING_PREFIX.length));
}

function localMirrorKey(collection: MirrorCollection, id: string): string | number | null {
  if (!isNumericCollection(collection)) return id;
  const num = Number(id);
  return Number.isInteger(num) && num > 0 ? num : null;
}

async function localPrimaryKeys(collection: MirrorCollection): Promise<string[]> {
  const table = mirrorTable(collection);
  if (!table) return [];
  return (await table.toCollection().primaryKeys()).map(String);
}

async function localSettingDocIds(): Promise<string[]> {
  const rows = await db.settings.toArray();
  return rows
    .filter((row) => SYNCED_SETTING_KEYS.has(row.key))
    .map((row) => `${SETTING_PREFIX}${row.key}`);
}

/* -------------------------------------------------------------------- pull */

/** `{docId: updateTime}` plus the docs themselves, or `null` if the cloud fetch failed. */
async function metadata(collection: string): Promise<{ times: Record<string, string>; docs: any[] } | null> {
  const allDocs = await listAll(collection);
  if (allDocs === null) return null;
  const docs =
    collection === 'tableOrders'
      ? allDocs.filter((doc) => isSyncedSettingDocId(documentId(doc.name)))
      : allDocs;
  const times: Record<string, string> = {};
  for (const doc of docs) times[documentId(doc.name)] = doc.updateTime ?? '';
  return { times, docs };
}

/** Returns `null` on network/HTTP error so callers never mistake an outage for an empty collection. */
async function listAll(collection: string): Promise<any[] | null> {
  const config = await configManager.getConfig();
  const base = await getBaseUrl();
  if (!config || !base) return null;
  const docs: any[] = [];
  let pageToken = '';
  do {
    const query = new URLSearchParams({ key: config.apiKey, pageSize: '1000' });
    if (pageToken) query.set('pageToken', pageToken);
    const page = await rest('GET', `${base}/${collection}?${query}`);
    if (page === null) return null;
    docs.push(...(page.documents ?? []));
    pageToken = page.nextPageToken ?? '';
  } while (pageToken);
  return docs;
}

async function runStructuredQuery(structuredQuery: Record<string, unknown>): Promise<any[] | null> {
  const config = await configManager.getConfig();
  const base = await getBaseUrl();
  if (!config || !base) return null;
  const res = await rest('POST', `${base}:runQuery?key=${config.apiKey}`, { structuredQuery });
  if (res === null) return null;
  if (!Array.isArray(res)) return null;
  recordServerClockFromIso(res.find((row: any) => typeof row?.readTime === 'string')?.readTime);
  return res.map((row: any) => row?.document).filter(Boolean);
}

async function fetchDoc(collection: string, id: string): Promise<any | null> {
  return rest('GET', url(`${collection}/${encodeURIComponent(id)}`));
}

async function applyMenuDoc(doc: any, updateTime: string): Promise<void> {
  const id = documentId(doc.name);
  const data: any = decodeFields(doc.fields ?? {});
  const { recipes, ...item } = data;
  await runAsRemoteApply(async () => {
    await db.menu.put({ ...item, id, updatedAt: toIso(updateTime) });
    await db.recipes.where('menuItemId').equals(id).delete();
    for (const row of recipes ?? []) {
      if (!row?.inventoryId) continue;
      await db.recipes.add({
        menuItemId: id,
        inventoryId: row.inventoryId,
        qtyRequired: Number(row.qtyRequired) || 0,
      });
    }
  });
  lastSentSig.delete(`menu/${id}`);
}

async function applyMirrorDoc(collection: MirrorCollection, doc: any, updateTime: string): Promise<void> {
  if (collection === 'menu') {
    await applyMenuDoc(doc, updateTime);
    return;
  }
  const table = mirrorTable(collection);
  if (!table) return;
  const rawId = documentId(doc.name);
  const id = localMirrorKey(collection, rawId);
  if (id === null) return;
  const data = decodeFields(doc.fields ?? {});
  await runAsRemoteApply(async () => {
    await table.put({ ...data, id, updatedAt: toIso(updateTime) });
  });
  lastSentSig.delete(`${collection}/${rawId}`);
}

function latestClosedShiftTimestamp(records: Array<Record<string, any>>): { iso: string; ms: number } {
  let iso = '';
  let ms = Number.NaN;
  for (const rec of records) {
    const parsed = Date.parse(String(rec?.closedAt || ''));
    if (Number.isFinite(parsed) && (!Number.isFinite(ms) || parsed > ms)) {
      ms = parsed;
      iso = String(rec.closedAt);
    }
  }
  return { iso, ms };
}

async function applySyncedSetting(doc: any): Promise<void> {
  const docId = documentId(doc.name);
  if (!isSyncedSettingDocId(docId)) return;
  const data = decodeFields(doc.fields ?? {});
  const key = String(data.key || docId.slice(SETTING_PREFIX.length));
  if (!SYNCED_SETTING_KEYS.has(key)) return;

  if (key === 'deletedClosedShiftIds') {
    const [existingDeleted, existingClosed] = await Promise.all([
      db.settings.get(key),
      db.settings.get('closedShiftReports'),
    ]);
    const mergedDeleted = mergeDeletedClosedShiftIds(existingDeleted?.value, data.value);
    const serializedDeleted = JSON.stringify(mergedDeleted);
    const filteredClosed = existingClosed?.value
      ? mergeClosedShiftReports<{ id: string; closedAt?: string; updatedAt?: string }>(
          existingClosed.value,
          [],
          mergedDeleted,
        )
      : null;
    await runAsRemoteApply(async () => {
      await db.settings.put({ key, value: serializedDeleted });
      if (filteredClosed) {
        const serializedClosed = JSON.stringify(filteredClosed);
        if (serializedClosed !== String(existingClosed?.value ?? '')) {
          await db.settings.put({ key: 'closedShiftReports', value: serializedClosed });
        }
      }
    });
    lastSentSig.delete(`tableOrders/${docId}`);
    return;
  }

  if (key === 'closedShiftReports') {
    const [existing, deletedRow] = await Promise.all([
      db.settings.get(key),
      db.settings.get('deletedClosedShiftIds'),
    ]);
    const merged = mergeClosedShiftReports<{ id: string; closedAt?: string; updatedAt?: string }>(
      existing?.value,
      data.value,
      deletedRow?.value,
    );
    const serialized = JSON.stringify(merged);
    await runAsRemoteApply(async () => {
      await db.settings.put({ key, value: serialized });
    });
    lastSentSig.delete(`tableOrders/${docId}`);
    return;
  }

  if (key === 'shiftStartTime') {
    const remoteStartStr = String(data.value || '').trim();
    const remoteMs = Date.parse(remoteStartStr);
    const closedRow = await db.settings.get('closedShiftReports');
    const newestClosed = latestClosedShiftTimestamp(parseClosedShiftReportsRaw(closedRow?.value));
    if (
      Number.isFinite(newestClosed.ms) &&
      (!Number.isFinite(remoteMs) || newestClosed.ms > remoteMs)
    ) {
      await runAsRemoteApply(async () => {
        await db.settings.put({ key, value: newestClosed.iso });
      });
      lastSentSig.delete(`tableOrders/${docId}`);
      return;
    }
  }

  await runAsRemoteApply(async () => {
    await db.settings.put({ key, value: data.value });
  });
  lastSentSig.delete(`tableOrders/${docId}`);
}

function buildCloudSalePatch(cloudId: string, data: Record<string, any>, updateTime: string): Partial<Sale> {
  const patch: Partial<Sale> = {
    cloudId,
    updatedAt: toIso(data.updatedAt) ?? toIso(updateTime),
  };
  if (data.kitchenStatus !== undefined) patch.kitchenStatus = data.kitchenStatus;
  if (data.deliveryStatus !== undefined) patch.deliveryStatus = data.deliveryStatus;
  if (data.refundedAmount !== undefined) patch.refundedAmount = data.refundedAmount;
  if (data.refundStatus !== undefined) patch.refundStatus = data.refundStatus;
  if (data.refunds !== undefined) patch.refunds = data.refunds;
  if (data.lockedCost !== undefined) patch.lockedCost = data.lockedCost;
  if (typeof data.shiftId === 'string' && data.shiftId.trim()) patch.shiftId = data.shiftId.trim();
  if (typeof data.orderNumber === 'string' && data.orderNumber.trim()) {
    patch.orderNumber = data.orderNumber.trim();
  }
  if (Number(data.localId)) patch.localId = Number(data.localId);
  if (data.voided !== undefined) patch.voided = Boolean(data.voided);
  if (data.voidedAt) patch.voidedAt = toIso(data.voidedAt) ?? String(data.voidedAt);
  if (data.voidedBy) patch.voidedBy = String(data.voidedBy);
  if (data.voidReason === 'VOIDED' || data.voidReason === 'REPLACED_BY_EDIT') {
    patch.voidReason = data.voidReason;
  }
  if (Array.isArray(data.items)) patch.items = data.items;
  return patch;
}

async function applySale(doc: any, updateTime: string): Promise<void> {
  const cloudId = documentId(doc.name);
  const data = decodeFields(doc.fields ?? {});
  const box = await getOutbox();
  const pendingLocalIds = new Set(box.upserts.sales ?? []);

  const existingByCloud = await db.sales.where('cloudId').equals(cloudId).first();
  if (existingByCloud?.id) {
    if (pendingLocalIds.has(String(existingByCloud.id)) || pushes.has(`sales/${existingByCloud.id}`)) {
      return;
    }
    await runAsRemoteApply(async () => {
      await db.sales.update(existingByCloud.id!, buildCloudSalePatch(cloudId, data, updateTime));
    });
    return;
  }

  // A poll can overtake the push's `cloudId` write-back. The local row is the
  // same sale when the ids collide *and* the figures agree — another till can
  // legitimately hold a different sale under the same numeric id.
  const known = Number(data.localId) ? await db.sales.get(Number(data.localId)) : undefined;
  if (known?.id && known.timestamp === toIso(data.createdAt) && Number(known.total) === Number(data.total ?? known.total)) {
    if (!pendingLocalIds.has(String(known.id)) && !pushes.has(`sales/${known.id}`)) {
      const patch = buildCloudSalePatch(cloudId, data, updateTime);
      if (!patch.orderNumber && !known.orderNumber) {
        patch.orderNumber = `HBR-${known.id}`;
      }
      await runAsRemoteApply(() => db.sales.update(known.id!, patch));
    }
    return;
  }

  await runAsRemoteApply(async () => {
    await db.sales.add({ ...cloudSaleToLocal(cloudId, data), id: undefined });
  });
}

async function applyCustomerDoc(doc: any, updateTime: string): Promise<void> {
  if (typeof db.customers?.put !== 'function') return;
  const rawId = documentId(doc.name);
  const data = decodeFields(doc.fields ?? {});
  const phoneId = normalizePhone(String(data.phone || data.id || rawId)) || rawId;
  if (!phoneId || /^__.*__$/.test(phoneId)) return;

  const box = await getOutbox();
  if ((box.upserts.customers ?? []).includes(phoneId) || pushes.has(`customers/${phoneId}`)) return;

  const existing = await db.customers.get(phoneId);
  const merged = mergeCustomerRecords(existing, { ...data, id: phoneId, phone: phoneId }, toIso(updateTime));
  await runAsRemoteApply(async () => {
    await db.customers.put(merged);
  });
  lastSentSig.delete(`customers/${phoneId}`);
}

async function applyOnlineOrder(doc: any): Promise<void> {
  const cloudId = documentId(doc.name);
  const order = cloudOrderToLocal(cloudId, decodeFields(doc.fields ?? {}));
  const local = await db.onlineOrders.where('cloudId').equals(cloudId).first();
  await runAsRemoteApply(async () => {
    if (local?.id) {
      await db.onlineOrders.put({ ...order, id: local.id });
    } else {
      await db.onlineOrders.add(order);
    }
  });
}

function inFlightKeys(collection: string): string[] {
  const prefix = `${collection}/`;
  const ids: string[] = [];
  for (const key of pushes.keys()) {
    if (key.startsWith(prefix)) ids.push(key.slice(prefix.length));
  }
  return ids;
}

function touchedSince(collection: string, sinceEpoch: number): string[] {
  const prefix = `${collection}/`;
  const ids: string[] = [];
  for (const [key, epoch] of recentlyPushed.entries()) {
    if (epoch > sinceEpoch && key.startsWith(prefix)) {
      ids.push(key.slice(prefix.length));
    }
  }
  return ids;
}

async function pushByCollection(collection: MirrorCollection | 'tableOrders', docId: string): Promise<void> {
  if (collection === 'tableOrders') {
    if (docId.startsWith(SETTING_PREFIX)) {
      await pushSetting(docId.slice(SETTING_PREFIX.length));
    }
    return;
  }
  if (collection === 'categories') return pushCategory(docId);
  if (collection === 'menu') return pushMenu(docId);
  if (collection === 'inventory') return pushInventory(docId);
  return pushMirrorDoc(collection, docId);
}

async function deleteRemovedLocal(collection: MirrorCollection | 'tableOrders', removed: string[]): Promise<void> {
  if (!removed.length) return;
  await runAsRemoteApply(async () => {
    if (collection === 'tableOrders') {
      for (const docId of removed) {
        if (isSyncedSettingDocId(docId)) {
          await db.settings.delete(docId.slice(SETTING_PREFIX.length));
          lastSentSig.delete(`tableOrders/${docId}`);
        }
      }
      return;
    }
    const table = mirrorTable(collection);
    if (!table) return;
    for (const rawId of removed) {
      const key = localMirrorKey(collection, rawId);
      if (key === null) continue;
      await table.delete(key);
      if (collection === 'menu') {
        await db.recipes.where('menuItemId').equals(rawId).delete();
      }
      lastSentSig.delete(`${collection}/${rawId}`);
    }
  });
}

async function applyDoc(collection: string, doc: any, updateTime: string): Promise<void> {
  if (collection === 'sales') return applySale(doc, updateTime);
  if (collection === 'onlineOrders') return applyOnlineOrder(doc);
  if (collection === 'tableOrders') return applySyncedSetting(doc);
  if (isMirrorCollection(collection)) return applyMirrorDoc(collection, doc, updateTime);
}

async function applyVoidedSales(voidedSaleIds: string[]): Promise<boolean> {
  const freshIds = voidedSaleIds.filter((id) => !appliedVoidIds.has(id));
  if (!freshIds.length) return false;

  const box = await getOutbox();
  const protectedIds = new Set<string>([
    ...(box.upserts.sales ?? []),
    ...(box.deletes.sales ?? []),
    ...inFlightKeys('sales'),
  ]);

  let updated = false;
  await runAsRemoteApply(async () => {
    for (const cloudId of freshIds) {
      if (protectedIds.has(cloudId)) continue;
      const existing = await db.sales.where('cloudId').equals(cloudId).first();
      if (existing) {
        if (existing.id && (protectedIds.has(String(existing.id)) || pushes.has(`sales/${existing.id}`))) {
          continue;
        }
        if (!existing.voided && existing.id != null) {
          const now = new Date().toISOString();
          await db.sales.update(existing.id, {
            voided: true,
            voidedAt: existing.voidedAt ?? now,
            voidReason: existing.voidReason ?? 'VOIDED',
            updatedAt: now,
          });
          updated = true;
        }
      }
      appliedVoidIds.add(cloudId);
    }
  });
  return updated;
}

function docFieldStamp(doc: any, fieldPath: string): string | undefined {
  const raw = decodeValue(doc?.fields?.[fieldPath]);
  return toIso(raw) ?? (fieldPath === 'updatedAt' ? toIso(decodeValue(doc?.fields?.createdAt)) : undefined) ?? toIso(doc?.updateTime);
}

function maxIsoStamp(docs: any[], fieldPath: string, current?: string): string {
  let maxMs = current ? Date.parse(current) : Number.NaN;
  let best = Number.isNaN(maxMs) ? '' : current!;
  for (const doc of docs) {
    const stamp = docFieldStamp(doc, fieldPath);
    if (!stamp) continue;
    const ms = Date.parse(stamp);
    if (!Number.isNaN(ms) && (Number.isNaN(maxMs) || ms > maxMs)) {
      maxMs = ms;
      best = stamp;
    }
  }
  return best || current || new Date().toISOString();
}

/** Pulls & merges cloud CRM profiles incrementally via `updatedAt` after initial load. Never deletes. */
async function pullCustomers(
  snap: Snapshot,
  watermarks: Watermarks,
): Promise<{ outcome: 'changed' | 'unchanged' | 'error'; watermarkUpdated: boolean }> {
  if (typeof db.customers?.toArray !== 'function') {
    snap.customers = snap.customers ?? {};
    return { outcome: 'unchanged', watermarkUpdated: false };
  }
  const pullStartEpoch = pushEpoch;
  const preInFlight = inFlightKeys('customers');
  const preSnap = snap.customers;
  const preWatermark = watermarks.customers;

  if (preWatermark && preSnap !== undefined) {
    const sinceIso = computeWatermarkQueryFloor(preWatermark, INCREMENTAL_OVERLAP_MS);
    const docs = await runStructuredQuery(buildIncrementalQuery('customers', 'updatedAt', sinceIso));
    if (docs === null) return { outcome: 'error', watermarkUpdated: false };

    const box = await getOutbox();
    const touched = new Set([
      ...preInFlight,
      ...inFlightKeys('customers'),
      ...touchedSince('customers', pullStartEpoch),
    ]);
    const protectedIds = new Set([
      ...(box.upserts.customers ?? []),
      ...(box.deletes.customers ?? []),
      ...touched,
    ]);

    const remote: Record<string, string> = {};
    for (const doc of docs) {
      remote[documentId(doc.name)] = doc.updateTime ?? '';
    }

    const changed = Object.keys(remote).filter(
      (id) => remote[id] !== preSnap[id] && !protectedIds.has(id),
    );
    const byId = new Map(docs.map((d) => [documentId(d.name), d]));
    for (const id of changed) {
      const doc = byId.get(id);
      if (doc?.fields) await applyCustomerDoc(doc, remote[id]);
    }

    const nextWatermark = maxIsoStamp(docs, 'updatedAt', preWatermark);
    const watermarkUpdated = nextWatermark !== preWatermark;
    if (watermarkUpdated) watermarks.customers = nextWatermark;

    if (!changed.length) {
      return { outcome: 'unchanged', watermarkUpdated };
    }

    const nextSnap: Record<string, string> = { ...preSnap };
    for (const [id, time] of Object.entries(remote)) {
      if (!protectedIds.has(id)) nextSnap[id] = time;
    }
    snap.customers = nextSnap;
    return { outcome: 'changed', watermarkUpdated };
  }

  const meta = await metadata('customers');
  if (!meta) return { outcome: 'error', watermarkUpdated: false };

  const { times: remote, docs } = meta;
  const seenMap = preSnap ?? {};
  const box = await getOutbox();
  const touched = new Set([
    ...preInFlight,
    ...inFlightKeys('customers'),
    ...touchedSince('customers', pullStartEpoch),
  ]);
  const protectedIds = new Set([...(box.upserts.customers ?? []), ...(box.deletes.customers ?? []), ...touched]);

  const changed = Object.keys(remote).filter(
    (id) => remote[id] !== seenMap[id] && !protectedIds.has(id),
  );

  const byId = new Map(docs.map((d) => [documentId(d.name), d]));
  for (const id of changed) {
    const doc = byId.get(id) ?? (await fetchDoc('customers', id));
    if (isRateLimited()) return { outcome: 'error', watermarkUpdated: false };
    if (doc?.fields) await applyCustomerDoc(doc, remote[id]);
  }

  // Upload any local customer profiles missing from cloud (non-destructive merge across devices).
  const localCustomers = await db.customers.toArray();
  const localOnlyIds = localCustomers
    .map((c) => normalizePhone(c.phone || c.id) || c.id)
    .filter((id) => Boolean(id) && !(id in remote) && !protectedIds.has(id));
  if (localOnlyIds.length > 0) {
    await runWithConcurrency(localOnlyIds, PULL_CONCURRENCY, (id) => pushCustomer(id));
  }

  snap.customers = mergePulledSnapshot(remote, snap.customers, protectedIds);
  const nextWatermark = maxIsoStamp(docs, 'updatedAt', preWatermark);
  const watermarkUpdated = nextWatermark !== preWatermark;
  watermarks.customers = nextWatermark;
  const snapshotInitialized = preSnap === undefined;
  return {
    outcome: changed.length > 0 || localOnlyIds.length > 0 || snapshotInitialized ? 'changed' : 'unchanged',
    watermarkUpdated,
  };
}

async function pullOnlineOrders(snap: Snapshot): Promise<'changed' | 'unchanged' | 'error'> {
  const pullStartEpoch = pushEpoch;
  const preInFlight = inFlightKeys('onlineOrders');
  const preSnap = snap.onlineOrders;
  const docs = await runStructuredQuery(buildActiveOnlineOrdersQuery());
  if (docs === null) return 'error';

  const box = await getOutbox();
  const touched = new Set([
    ...preInFlight,
    ...inFlightKeys('onlineOrders'),
    ...touchedSince('onlineOrders', pullStartEpoch),
  ]);
  const protectedIds = new Set([...(box.deletes.onlineOrders ?? []), ...(box.upserts.onlineOrders ?? []), ...touched]);

  const seenMap = preSnap ?? {};
  const remote: Record<string, string> = {};
  for (const doc of docs) {
    remote[documentId(doc.name)] = doc.updateTime ?? '';
  }

  const changed = Object.keys(remote).filter(
    (id) => remote[id] !== seenMap[id] && !protectedIds.has(id),
  );

  const byId = new Map(docs.map((d) => [documentId(d.name), d]));
  let didChange = changed.length > 0;
  for (const id of changed) {
    const doc = byId.get(id) ?? (await fetchDoc('onlineOrders', id));
    if (isRateLimited()) return 'error';
    if (doc?.fields) await applyOnlineOrder(doc);
  }

  // If a locally active order no longer matches the active status query, fetch that single
  // document so transitions to COMPLETED or REJECTED propagate without scanning history.
  const localOrders = typeof db.onlineOrders?.toArray === 'function' ? await db.onlineOrders.toArray() : [];
  const returnedIds = new Set(Object.keys(remote));
  for (const local of localOrders) {
    if (!local.cloudId || !ACTIVE_ONLINE_STATUS_SET.has(local.status) || returnedIds.has(local.cloudId)) continue;
    if (protectedIds.has(local.cloudId)) continue;
    const doc = await rest('GET', url(`onlineOrders/${encodeURIComponent(local.cloudId)}`), undefined, {
      allowNotFound: true,
    });
    if (doc === null) return 'error';
    if (doc.__notFound) continue;
    if (doc?.fields) {
      await applyOnlineOrder(doc);
      remote[local.cloudId] = doc.updateTime ?? '';
      didChange = true;
    }
  }

  const snapshotInitialized = preSnap === undefined;
  if (!didChange && !snapshotInitialized) return 'unchanged';

  const nextSnap: Record<string, string> = { ...(preSnap ?? {}) };
  for (const [id, time] of Object.entries(remote)) {
    if (!protectedIds.has(id)) nextSnap[id] = time;
  }
  snap.onlineOrders = nextSnap;
  return 'changed';
}

async function pullIncrementalCollection(
  collection: 'sales' | 'auditLogs',
  fieldPath: string,
  snap: Snapshot,
  watermarks: Watermarks,
  floorOverrideIso?: string,
): Promise<{ outcome: 'changed' | 'unchanged' | 'error'; watermarkUpdated: boolean }> {
  const pullStartEpoch = pushEpoch;
  const preInFlight = inFlightKeys(collection);
  const preSnap = snap[collection];
  const preWatermark = watermarks[collection];

  if (preWatermark && preSnap !== undefined) {
    let sinceIso = computeWatermarkQueryFloor(preWatermark, INCREMENTAL_OVERLAP_MS);
    if (collection === 'sales' && serverClockSeen) {
      const serverMs = serverNowMs();
      const wmMs = Date.parse(preWatermark);
      if (Number.isFinite(wmMs) && wmMs > serverMs + SERVER_CLOCK_SKEW_TOLERANCE_MS) {
        const serverFloorIso = computeWatermarkQueryFloor(
          new Date(serverMs).toISOString(),
          INCREMENTAL_OVERLAP_MS,
        );
        if (serverFloorIso < sinceIso) sinceIso = serverFloorIso;
      }
    }
    if (floorOverrideIso) {
      const floorMs = Date.parse(floorOverrideIso);
      const sinceMs = Date.parse(sinceIso);
      if (Number.isFinite(floorMs) && (!Number.isFinite(sinceMs) || floorMs < sinceMs)) {
        sinceIso = new Date(floorMs).toISOString();
      }
    }
    const docs = await runStructuredQuery(buildIncrementalQuery(collection, fieldPath, sinceIso));
    if (docs === null) return { outcome: 'error', watermarkUpdated: false };

    const box = await getOutbox();
    const touched = new Set([
      ...preInFlight,
      ...inFlightKeys(collection),
      ...touchedSince(collection, pullStartEpoch),
    ]);
    const protectedIds = new Set([
      ...(box.deletes[collection] ?? []),
      ...(box.upserts[collection] ?? []),
      ...touched,
    ]);

    const remote: Record<string, string> = {};
    for (const doc of docs) {
      remote[documentId(doc.name)] = doc.updateTime ?? '';
    }

    const changedSet = new Set(
      Object.keys(remote).filter(
        (id) => remote[id] !== preSnap[id] && !protectedIds.has(id),
      ),
    );
    const byId = new Map(docs.map((d) => [documentId(d.name), d]));
    if (collection === 'sales' && floorOverrideIso) {
      for (const doc of docs) {
        const id = documentId(doc.name);
        if (changedSet.has(id) || protectedIds.has(id) || !doc?.fields) continue;
        const remoteShiftId = decodeValue(doc.fields.shiftId);
        const remoteVoided = decodeValue(doc.fields.voided);
        const remoteRefunded = decodeValue(doc.fields.refundedAmount);
        const existing = await db.sales.where('cloudId').equals(id).first();
        if (
          !existing ||
          (typeof remoteShiftId === 'string' && remoteShiftId.trim() && existing.shiftId !== remoteShiftId.trim()) ||
          (remoteVoided !== undefined && Boolean(remoteVoided) !== Boolean(existing.voided)) ||
          (remoteRefunded !== undefined && Number(remoteRefunded || 0) !== Number(existing.refundedAmount || 0))
        ) {
          changedSet.add(id);
        }
      }
    }
    const changed = [...changedSet];
    for (const id of changed) {
      const doc = byId.get(id);
      if (doc?.fields) await applyDoc(collection, doc, remote[id]);
    }

    const nextWatermark = maxIsoStamp(docs, fieldPath, preWatermark);
    const watermarkUpdated = nextWatermark !== preWatermark;
    if (watermarkUpdated) watermarks[collection] = nextWatermark;

    if (!changed.length) {
      return { outcome: 'unchanged', watermarkUpdated };
    }

    if (collection === 'sales') {
      void reconcileCustomersFromSales().catch(() => {});
    }

    const nextSnap: Record<string, string> = { ...preSnap };
    for (const [id, time] of Object.entries(remote)) {
      if (!protectedIds.has(id)) nextSnap[id] = time;
    }
    snap[collection] = nextSnap;
    return { outcome: 'changed', watermarkUpdated };
  }

  // First sync on this device: do one full pull to initialize snapshot + watermark.
  const preSeenKeys = preSnap !== undefined ? Object.keys(preSnap) : undefined;
  const meta = await metadata(collection);
  if (!meta) return { outcome: 'error', watermarkUpdated: false };

  const { times: remote, docs } = meta;
  const seenMap = preSnap ?? {};
  const box = await getOutbox();
  const touched = new Set([
    ...preInFlight,
    ...inFlightKeys(collection),
    ...touchedSince(collection, pullStartEpoch),
  ]);
  const protectedIds = new Set([
    ...(box.deletes[collection] ?? []),
    ...(box.upserts[collection] ?? []),
    ...touched,
  ]);

  const changed = Object.keys(remote).filter(
    (id) => remote[id] !== seenMap[id] && !protectedIds.has(id),
  );

  let removed: string[] = [];
  let shouldBootstrapCloud = false;
  let localKeys: string[] = [];

  if (collection === 'auditLogs') {
    localKeys = await localPrimaryKeys('auditLogs');
    const reconciled = reconcileMirrorCollection({
      remoteIds: Object.keys(remote),
      seenIds: preSeenKeys,
      localIds: localKeys,
      pendingUpsertIds: new Set([...(box.upserts.auditLogs ?? []), ...touched]),
    });
    removed = reconciled.toDelete;
    shouldBootstrapCloud = reconciled.shouldBootstrapCloud;
  }

  if (shouldBootstrapCloud && collection === 'auditLogs') {
    snap.auditLogs = mergePulledSnapshot(remote, snap.auditLogs, protectedIds);
    await runWithConcurrency(localKeys, PULL_CONCURRENCY, (id) => pushByCollection('auditLogs', id));
    const afterBox = await getOutbox();
    const hasPending =
      (afterBox.upserts.auditLogs?.length ?? 0) > 0 || (afterBox.deletes.auditLogs?.length ?? 0) > 0;
    watermarks.auditLogs = new Date().toISOString();
    return { outcome: hasPending ? 'error' : 'changed', watermarkUpdated: true };
  }

  const snapshotInitialized = preSnap === undefined;
  const byId = new Map(docs.map((d) => [documentId(d.name), d]));
  for (const id of changed) {
    const doc = byId.get(id) ?? (await fetchDoc(collection, id));
    if (isRateLimited()) return { outcome: 'error', watermarkUpdated: false };
    if (doc?.fields) await applyDoc(collection, doc, remote[id]);
  }

  if (collection === 'auditLogs' && removed.length > 0) {
    await deleteRemovedLocal('auditLogs', removed);
  }

  if (collection === 'sales' && (changed.length > 0 || removed.length > 0)) {
    void reconcileCustomersFromSales().catch(() => {});
  }

  snap[collection] = mergePulledSnapshot(remote, snap[collection], protectedIds);
  const nextWatermark = maxIsoStamp(docs, fieldPath, preWatermark);
  const watermarkUpdated = nextWatermark !== preWatermark;
  watermarks[collection] = nextWatermark;

  const didChange = changed.length > 0 || removed.length > 0 || snapshotInitialized;
  return { outcome: didChange ? 'changed' : 'unchanged', watermarkUpdated };
}

async function pullCollection(collection: string, snap: Snapshot): Promise<'changed' | 'unchanged' | 'error'> {
  const pullStartEpoch = pushEpoch;
  const preInFlight = inFlightKeys(collection);
  const preSnap = snap[collection];
  const preSeenKeys = preSnap !== undefined ? Object.keys(preSnap) : undefined;
  const meta = await metadata(collection);
  if (!meta) return 'error';
  const { times: remote, docs } = meta;
  const seen = preSnap;
  const seenMap = seen ?? {};
  const box = await getOutbox();
  const pendingDeletes = new Set(box.deletes[collection] ?? []);
  const touched = new Set([
    ...preInFlight,
    ...inFlightKeys(collection),
    ...touchedSince(collection, pullStartEpoch),
  ]);
  const pendingUpserts = new Set([...(box.upserts[collection] ?? []), ...touched]);
  const protectedIds = new Set([...pendingDeletes, ...pendingUpserts]);

  const changed = Object.keys(remote).filter(
    (id) => remote[id] !== seenMap[id] && !protectedIds.has(id),
  );

  let removed: string[] = [];
  let shouldBootstrapCloud = false;
  let localKeys: string[] = [];
  const mirrorLike = isMirrorCollection(collection) || collection === 'tableOrders';

  if (mirrorLike) {
    localKeys =
      collection === 'tableOrders'
        ? await localSettingDocIds()
        : await localPrimaryKeys(collection as MirrorCollection);
    const reconciled = reconcileMirrorCollection({
      remoteIds: Object.keys(remote),
      seenIds: preSeenKeys,
      localIds: localKeys,
      pendingUpsertIds: pendingUpserts,
    });
    removed =
      collection === 'tableOrders'
        ? reconciled.toDelete.filter((docId) => !NON_DELETABLE_SETTING_KEYS.has(docId.slice(SETTING_PREFIX.length)))
        : reconciled.toDelete;
    shouldBootstrapCloud = reconciled.shouldBootstrapCloud;
  }

  if (collection === 'categories') {
    await db.settings.put({ key: CATEGORIES_INITIALIZED_KEY, value: 'true' });
  }

  if (shouldBootstrapCloud && mirrorLike) {
    snap[collection] = mergePulledSnapshot(remote, snap[collection], protectedIds);
    const target = collection as MirrorCollection | 'tableOrders';
    await runWithConcurrency(localKeys, PULL_CONCURRENCY, (id) => pushByCollection(target, id));
    if (collection === 'tableOrders' && !localKeys.includes(`${SETTING_PREFIX}shiftStartTime`)) {
      const anchoredStart = await resolveSharedShiftStartAnchor();
      await runAsRemoteApply(() => db.settings.put({ key: 'shiftStartTime', value: anchoredStart }));
      await pushSetting('shiftStartTime');
    }
    const afterBox = await getOutbox();
    const hasPending =
      (afterBox.upserts[collection]?.length ?? 0) > 0 || (afterBox.deletes[collection]?.length ?? 0) > 0;
    return hasPending ? 'error' : 'changed';
  }

  const snapshotInitialized = seen === undefined;
  let extraPushed = false;
  if (!changed.length && !removed.length && !snapshotInitialized && collection !== 'tableOrders') {
    return 'unchanged';
  }

  const orderedChanged =
    collection === 'tableOrders'
      ? [...changed].sort((a, b) => {
          const priority = (id: string) =>
            id === `${SETTING_PREFIX}deletedClosedShiftIds`
              ? 0
              : id === `${SETTING_PREFIX}closedShiftReports`
                ? 1
                : id === `${SETTING_PREFIX}shiftStartTime`
                  ? 2
                  : 3;
          return priority(a) - priority(b);
        })
      : changed;

  const byId = new Map(docs.map((d) => [documentId(d.name), d]));

  let remoteShiftSuperseded = false;
  if (collection === 'tableOrders') {
    const localClosedRow = await db.settings.get('closedShiftReports');
    const localNewest = latestClosedShiftTimestamp(parseClosedShiftReportsRaw(localClosedRow?.value));
    const remoteStartDoc = byId.get(`${SETTING_PREFIX}shiftStartTime`);
    const remoteStartStr = remoteStartDoc?.fields
      ? String(decodeFields(remoteStartDoc.fields).value || '').trim()
      : '';
    const remoteStartMs = Date.parse(remoteStartStr);
    remoteShiftSuperseded =
      Number.isFinite(localNewest.ms) &&
      Number.isFinite(remoteStartMs) &&
      localNewest.ms > remoteStartMs;
  }

  for (const id of orderedChanged) {
    if (
      collection === 'tableOrders' &&
      remoteShiftSuperseded &&
      (id === `${SETTING_PREFIX}shiftOpeningCash` || id === `${SETTING_PREFIX}shiftOpenedBy`)
    ) {
      continue;
    }
    const doc = byId.get(id) ?? (await fetchDoc(collection, id));
    if (isRateLimited()) return 'error';
    if (doc?.fields) await applyDoc(collection, doc, remote[id]);
  }

  const effectiveRemoved =
    collection === 'tableOrders' && remoteShiftSuperseded
      ? removed.filter(
          (docId) =>
            docId !== `${SETTING_PREFIX}shiftOpeningCash` &&
            docId !== `${SETTING_PREFIX}shiftOpenedBy`,
        )
      : removed;

  if (mirrorLike && effectiveRemoved.length > 0) {
    await deleteRemovedLocal(collection as MirrorCollection | 'tableOrders', effectiveRemoved);
  }

  let pushedDocIds: string[] = [];
  if (collection === 'tableOrders') {
    const reconciled = await reconcilePulledShiftSettings(byId, remote, protectedIds);
    if (reconciled.changed) extraPushed = true;
    pushedDocIds = reconciled.pushedDocIds;
  }

  snap[collection] = mergePulledSnapshot(remote, snap[collection], protectedIds);

  if (pushedDocIds.length > 0) {
    const afterBox = await getOutbox();
    const stillPending = new Set([
      ...(afterBox.upserts.tableOrders ?? []),
      ...(afterBox.deletes.tableOrders ?? []),
    ]);
    if (isRateLimited() || pushedDocIds.some((id) => stillPending.has(id))) {
      return 'error';
    }
  }

  return changed.length > 0 || effectiveRemoved.length > 0 || snapshotInitialized || extraPushed
    ? 'changed'
    : 'unchanged';
}

/**
 * Reconciles shift state even when cloud `updateTime`s still match `sync.snapshot`
 * (pre-outbox stranded shift closes or corrupt local snapshots).
 */
async function reconcilePulledShiftSettings(
  byId: Map<string, any>,
  remote: Record<string, string>,
  protectedIds: Set<string>,
): Promise<{ changed: boolean; pushedDocIds: string[] }> {
  let didMutate = false;
  const pushedDocIds: string[] = [];
  let advancedRemoteShiftWindow = false;

  const deletedDocId = `${SETTING_PREFIX}deletedClosedShiftIds`;
  const localDeletedRow = await db.settings.get('deletedClosedShiftIds');
  const localDeleted = parseDeletedClosedShiftIds(localDeletedRow?.value);
  const remoteDeletedDoc = byId.get(deletedDocId);
  const remoteDeleted = remoteDeletedDoc?.fields
    ? parseDeletedClosedShiftIds(decodeFields(remoteDeletedDoc.fields).value)
    : [];
  const mergedDeleted = mergeDeletedClosedShiftIds(localDeleted, remoteDeleted);

  if (!protectedIds.has(deletedDocId) && mergedDeleted.length > 0) {
    const remoteDeletedSet = new Set(remoteDeleted);
    const localDeletedSet = new Set(localDeleted);
    const remoteMissingTombstones = mergedDeleted.some((id) => !remoteDeletedSet.has(id));
    const localMissingTombstones = mergedDeleted.some((id) => !localDeletedSet.has(id));
    const serializedDeleted = JSON.stringify(mergedDeleted);
    if (localMissingTombstones || (remoteMissingTombstones && serializedDeleted !== String(localDeletedRow?.value ?? ''))) {
      await runAsRemoteApply(() => db.settings.put({ key: 'deletedClosedShiftIds', value: serializedDeleted }));
      didMutate = true;
    }
    if (remoteMissingTombstones) {
      lastSentSig.delete(`tableOrders/${deletedDocId}`);
      protectedIds.add(deletedDocId);
      pushedDocIds.push(deletedDocId);
      await pushSetting('deletedClosedShiftIds');
      didMutate = true;
      if (isRateLimited()) return { changed: didMutate, pushedDocIds };
    }
  }

  const closedDocId = `${SETTING_PREFIX}closedShiftReports`;
  const localClosedRow = await db.settings.get('closedShiftReports');
  const localClosed = parseClosedShiftReportsRaw(localClosedRow?.value);
  const remoteClosedDoc = byId.get(closedDocId);
  const remoteClosed = remoteClosedDoc?.fields
    ? parseClosedShiftReportsRaw(decodeFields(remoteClosedDoc.fields).value)
    : [];
  const merged = mergeClosedShiftReports<{ id: string; closedAt?: string; updatedAt?: string }>(
    localClosed,
    remoteClosed,
    mergedDeleted,
  );

  if (!protectedIds.has(closedDocId)) {
    const deletedSet = new Set(mergedDeleted);
    const remoteIds = new Set(remoteClosed.map((r) => r.id));
    const localIds = new Set(localClosed.map((r) => r.id));
    const remoteById = new Map(remoteClosed.map((r) => [r.id, r]));
    const remoteHasTombstoned = remoteClosed.some((r) => deletedSet.has(r.id));
    const localHasTombstoned = localClosed.some((r) => deletedSet.has(r.id));
    const remoteMissingIds = merged.some((r) => !remoteIds.has(r.id));
    const localMissingIds = merged.some((r) => !localIds.has(r.id));
    const remoteHasStaleEdit = merged.some((r) => {
      const remoteRec = remoteById.get(r.id);
      if (!remoteRec) return false;
      const mergedMs = Date.parse(String(r.updatedAt || ''));
      const remoteMs = Date.parse(String(remoteRec.updatedAt || ''));
      if (Number.isFinite(mergedMs) && Number.isFinite(remoteMs)) return mergedMs > remoteMs;
      return Number.isFinite(mergedMs) && !Number.isFinite(remoteMs);
    });
    const remoteNeedsPush = remoteMissingIds || remoteHasTombstoned || remoteHasStaleEdit;
    const serialized = JSON.stringify(merged);

    if (
      localMissingIds ||
      localHasTombstoned ||
      (serialized !== String(localClosedRow?.value ?? '') && (remoteNeedsPush || remoteClosed.length > 0))
    ) {
      if (serialized !== String(localClosedRow?.value ?? '')) {
        await runAsRemoteApply(() => db.settings.put({ key: 'closedShiftReports', value: serialized }));
        didMutate = true;
      }
    }
    if (remoteNeedsPush) {
      lastSentSig.delete(`tableOrders/${closedDocId}`);
      protectedIds.add(closedDocId);
      pushedDocIds.push(closedDocId);
      await pushSetting('closedShiftReports');
      didMutate = true;
      if (isRateLimited()) return { changed: didMutate, pushedDocIds };
    }
  }

  const startDocId = `${SETTING_PREFIX}shiftStartTime`;
  const newestClosed = latestClosedShiftTimestamp(merged);

  if (!protectedIds.has(startDocId)) {
    const localStartRow = await db.settings.get('shiftStartTime');
    const localStartStr = typeof localStartRow?.value === 'string' ? localStartRow.value.trim() : '';
    const localStartMs = Date.parse(localStartStr);
    const remoteStartDoc = byId.get(startDocId);
    const remoteStartStr = remoteStartDoc?.fields
      ? String(decodeFields(remoteStartDoc.fields).value || '').trim()
      : '';
    const remoteStartMs = Date.parse(remoteStartStr);

    if (!(startDocId in remote)) {
      let targetStart = localStartStr;
      if (Number.isFinite(newestClosed.ms) && (!Number.isFinite(localStartMs) || newestClosed.ms > localStartMs)) {
        targetStart = newestClosed.iso;
      } else if (!targetStart) {
        targetStart = await resolveSharedShiftStartAnchor();
      }
      if (targetStart && targetStart !== localStartStr) {
        await runAsRemoteApply(() => db.settings.put({ key: 'shiftStartTime', value: targetStart }));
      }
      lastSentSig.delete(`tableOrders/${startDocId}`);
      protectedIds.add(startDocId);
      pushedDocIds.push(startDocId);
      await pushSetting('shiftStartTime');
      didMutate = true;
      if (isRateLimited()) return { changed: didMutate, pushedDocIds };
    } else if (
      Number.isFinite(newestClosed.ms) &&
      (!Number.isFinite(remoteStartMs) || newestClosed.ms > remoteStartMs)
    ) {
      const authoritativeStart =
        Number.isFinite(localStartMs) && localStartMs >= newestClosed.ms
          ? localStartStr
          : newestClosed.iso;
      if (authoritativeStart !== localStartStr) {
        await runAsRemoteApply(() => db.settings.put({ key: 'shiftStartTime', value: authoritativeStart }));
      }
      lastSentSig.delete(`tableOrders/${startDocId}`);
      protectedIds.add(startDocId);
      pushedDocIds.push(startDocId);
      await pushSetting('shiftStartTime');
      didMutate = true;
      advancedRemoteShiftWindow = true;
      if (isRateLimited()) return { changed: didMutate, pushedDocIds };
    } else if (
      Number.isFinite(remoteStartMs) &&
      (!Number.isFinite(localStartMs) || remoteStartMs > localStartMs)
    ) {
      await runAsRemoteApply(() => db.settings.put({ key: 'shiftStartTime', value: remoteStartStr }));
      lastSentSig.delete(`tableOrders/${startDocId}`);
      didMutate = true;

      for (const key of ['shiftOpeningCash', 'shiftOpenedBy'] as const) {
        const docId = `${SETTING_PREFIX}${key}`;
        if (protectedIds.has(docId)) continue;
        const remoteDoc = byId.get(docId);
        if (remoteDoc?.fields) {
          const val = decodeFields(remoteDoc.fields).value;
          await runAsRemoteApply(() => db.settings.put({ key, value: val }));
        } else {
          await runAsRemoteApply(() => db.settings.delete(key));
        }
        lastSentSig.delete(`tableOrders/${docId}`);
      }
    }
  }

  if (advancedRemoteShiftWindow) {
    for (const key of ['shiftOpeningCash', 'shiftOpenedBy'] as const) {
      const docId = `${SETTING_PREFIX}${key}`;
      if (protectedIds.has(docId)) continue;
      const localRow = await db.settings.get(key);
      const hasRemote = docId in remote;
      const remoteVal =
        hasRemote && byId.get(docId)?.fields ? decodeFields(byId.get(docId).fields).value : undefined;

      if (!localRow) {
        if (hasRemote) {
          lastSentSig.delete(`tableOrders/${docId}`);
          protectedIds.add(docId);
          pushedDocIds.push(docId);
          await pushSetting(key);
          didMutate = true;
        }
      } else if (key === 'shiftOpeningCash' && Number(localRow.value) <= 0) {
        if (hasRemote && Number(remoteVal) > 0) {
          await runAsRemoteApply(() => db.settings.delete(key));
          lastSentSig.delete(`tableOrders/${docId}`);
          protectedIds.add(docId);
          pushedDocIds.push(docId);
          await pushSetting(key);
          didMutate = true;
        }
      } else if (!hasRemote || String(remoteVal ?? '') !== String(localRow.value ?? '')) {
        lastSentSig.delete(`tableOrders/${docId}`);
        protectedIds.add(docId);
        pushedDocIds.push(docId);
        await pushSetting(key);
        didMutate = true;
      }

      if (isRateLimited()) return { changed: didMutate, pushedDocIds };
    }
  }

  return { changed: didMutate, pushedDocIds };
}

async function resolveSharedShiftStartAnchor(): Promise<string> {
  const closedRow = await db.settings.get('closedShiftReports');
  const newestClosed = latestClosedShiftTimestamp(parseClosedShiftReportsRaw(closedRow?.value));
  if (newestClosed.iso) return newestClosed.iso;

  const localSales =
    typeof db.sales?.toArray === 'function' ? await db.sales.toArray().catch(() => []) : [];
  let earliestIso = '';
  let earliestMs = Number.NaN;
  for (const sale of localSales) {
    if (!sale || sale.shiftId || sale.voided) continue;
    if (sale.voidReason === 'VOIDED' || sale.voidReason === 'REPLACED_BY_EDIT') continue;
    const ms = Date.parse(String(sale.timestamp || ''));
    if (Number.isFinite(ms) && (!Number.isFinite(earliestMs) || ms < earliestMs)) {
      earliestMs = ms;
      earliestIso = String(sale.timestamp);
    }
  }
  if (earliestIso) return earliestIso;

  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
}

/** Retries any pending offline/failed pushes with bounded concurrency; stops early on 429. */
async function flushOutbox(): Promise<{ hadError: boolean; flushedTier2: boolean }> {
  const box = await getOutbox();
  const hasQueued = hasPendingOutbox(box);

  const queuedSaleIds = new Set(box.upserts.sales ?? []);
  const unsyncedSaleIds: number[] = [];
  if (typeof db.sales?.toArray === 'function') {
    const allLocalSales = await db.sales.toArray().catch(() => []);
    for (const sale of allLocalSales) {
      if (!sale?.cloudId && sale?.id != null && !queuedSaleIds.has(String(sale.id))) {
        queuedSaleIds.add(String(sale.id));
        unsyncedSaleIds.push(sale.id);
      }
    }
  }

  if (!hasQueued && unsyncedSaleIds.length === 0) return { hadError: false, flushedTier2: false };

  const jobs: Array<() => Promise<void>> = [];
  let flushedTier2 = false;

  for (const collection of MIRROR_COLLECTIONS) {
    const ids = new Set([...(box.deletes[collection] ?? []), ...(box.upserts[collection] ?? [])]);
    if (ids.size > 0 && (TIER2_COLLECTIONS as readonly string[]).includes(collection)) {
      flushedTier2 = true;
    }
    for (const id of ids) {
      jobs.push(() => pushByCollection(collection, id));
    }
  }

  for (const docId of new Set([...(box.deletes.tableOrders ?? []), ...(box.upserts.tableOrders ?? [])])) {
    jobs.push(() => pushByCollection('tableOrders', docId));
  }

  for (const localIdStr of box.upserts.sales ?? []) {
    const localId = Number(localIdStr);
    if (Number.isFinite(localId) && localId > 0) jobs.push(() => pushSale(localId));
  }
  for (const localId of unsyncedSaleIds) {
    jobs.push(() => pushSale(localId));
  }

  for (const phoneId of box.upserts.customers ?? []) {
    jobs.push(() => pushCustomer(phoneId));
  }

  for (const cloudId of box.deletes.sales ?? []) {
    jobs.push(() => deleteSale(cloudId));
  }

  for (const cloudId of box.upserts.onlineOrders ?? []) {
    jobs.push(async () => {
      const row = await db.onlineOrders.where('cloudId').equals(cloudId).first();
      if (row) {
        await pushOrder(row);
      } else {
        await clearOutbox('onlineOrders', cloudId, 'upsert');
      }
    });
  }

  await runWithConcurrency(jobs, OUTBOX_CONCURRENCY, (run) => run());

  const remaining = await getOutbox();
  return { hadError: hasPendingOutbox(remaining), flushedTier2 };
}

let inFlight: Promise<boolean> | null = null;
let tier2Initialized = false;
let lastOnlineOrdersPullAt = 0;

function normalizeSyncArgs(arg: boolean | SyncOptions): Required<Pick<SyncOptions, 'mode' | 'includeTier2' | 'manual' | 'reconcileShift'>> & {
  collections?: readonly string[];
  salesFloorIso?: string;
} {
  if (typeof arg === 'boolean') {
    return { mode: 'full', includeTier2: arg, manual: false, reconcileShift: false };
  }
  return {
    mode: arg.mode ?? 'full',
    includeTier2: arg.includeTier2 ?? true,
    collections: arg.collections,
    manual: arg.manual ?? false,
    reconcileShift: arg.reconcileShift ?? false,
    salesFloorIso: arg.salesFloorIso,
  };
}

/** Flushes queued local writes, polls `tableOrders/sync_versions_v1`, and pulls only dirty/due collections. */
export function syncNow(options: boolean | SyncOptions = true): Promise<boolean> {
  const opts = normalizeSyncArgs(options);
  if (inFlight) {
    if (opts.collections?.length || opts.manual || opts.reconcileShift) {
      const prev = inFlight;
      return prev.catch(() => false).then(() => syncNow(options));
    }
    return inFlight;
  }

  let currentRun: Promise<boolean>;
  currentRun = (async () => {
    if (!isSyncEnabled()) {
      setStatus({ state: 'off', rateLimited: false, retryAt: undefined });
      return false;
    }

    if (isRateLimited()) {
      if (opts.manual && Date.now() - lastRateLimitAt >= 5_000) {
        // Allow one explicit manual probe after 5s while preserving streak for exponential backoff.
        rateLimitUntil = 0;
      } else {
        return false;
      }
    }

    setStatus({ state: 'syncing', error: undefined, rateLimited: false, retryAt: undefined });

    const outboxResult = await flushOutbox();
    let hadError = outboxResult.hadError;
    if (isRateLimited()) return false;

    await loadPendingDirty();
    if (pendingDirtyCollections.size > 0 || pendingVoidManifestFlush) {
      await flushVersionManifest();
    }
    if (isRateLimited()) return false;

    const manifest = await fetchSyncVersions();
    if (manifest === null) {
      return false;
    }

    const snap = await getSnapshot();
    const watermarks = await getWatermarks();
    const seenVersions = await getSeenVersions();
    const deviceId = await getDeviceId();

    const voidsRemoved = await applyVoidedSales(manifest.voidedSaleIds);
    let changed = voidsRemoved;
    let watermarksChanged = false;
    const salesFloorIso =
      opts.salesFloorIso ??
      (opts.manual && opts.mode === 'poll' ? await computeShiftSalesFloorIso() : undefined);

    let collectionsToPull: string[];
    const pullTier2 = opts.includeTier2 || !tier2Initialized || outboxResult.flushedTier2;
    if (opts.collections?.length) {
      collectionsToPull = [...new Set(opts.collections)];
    } else if (opts.mode === 'poll') {
      const pullSet = new Set(diffRemoteVersions(manifest.collections, seenVersions, deviceId, ALL_COLLECTIONS));
      if (opts.manual) {
        pullSet.add('tableOrders');
        pullSet.add('sales');
      } else if (opts.reconcileShift) {
        pullSet.add('tableOrders');
      }
      const onlineMinInterval =
        Date.now() - lastActivityAt >= IDLE_AFTER_MS
          ? IDLE_ONLINE_ORDERS_MIN_INTERVAL_MS
          : ONLINE_ORDERS_MIN_INTERVAL_MS;
      if (opts.manual || Date.now() - lastOnlineOrdersPullAt >= onlineMinInterval) {
        pullSet.add('onlineOrders');
      }
      collectionsToPull = [...pullSet];
    } else {
      collectionsToPull = [...(pullTier2 ? ALL_COLLECTIONS : TIER1_COLLECTIONS)];
    }

    const succeededCollections: string[] = [];

    await runWithConcurrency(collectionsToPull, PULL_CONCURRENCY, async (collection) => {
      try {
        let outcome: 'changed' | 'unchanged' | 'error';
        if (collection === 'onlineOrders') {
          outcome = await pullOnlineOrders(snap);
          if (outcome !== 'error') lastOnlineOrdersPullAt = Date.now();
        } else if (collection === 'customers') {
          const res = await pullCustomers(snap, watermarks);
          outcome = res.outcome;
          if (res.watermarkUpdated) watermarksChanged = true;
        } else if (collection === 'sales') {
          const res = await pullIncrementalCollection('sales', 'updatedAt', snap, watermarks, salesFloorIso);
          outcome = res.outcome;
          if (res.watermarkUpdated) watermarksChanged = true;
        } else if (collection === 'auditLogs') {
          const res = await pullIncrementalCollection('auditLogs', 'timestamp', snap, watermarks);
          outcome = res.outcome;
          if (res.watermarkUpdated) watermarksChanged = true;
        } else {
          outcome = await pullCollection(collection, snap);
        }

        if (outcome === 'changed') {
          changed = true;
          succeededCollections.push(collection);
        } else if (outcome === 'unchanged') {
          succeededCollections.push(collection);
        } else {
          hadError = true;
        }
      } catch (err) {
        hadError = true;
        if (!isRateLimited()) {
          setStatus({
            state: 'error',
            rateLimited: false,
            retryAt: undefined,
            error: err instanceof Error ? err.message : 'pull failed',
          });
        }
      }
    });

    // If initial cloud seeding dirtied collections during pull, publish manifest right away.
    if ((pendingDirtyCollections.size > 0 || pendingVoidManifestFlush) && !isRateLimited()) {
      await flushVersionManifest();
    }

    if (opts.mode === 'full' && pullTier2 && !hadError) tier2Initialized = true;
    if (changed) {
      lastActivityAt = Date.now();
      await writeSnapshot(snap);
    }
    if (watermarksChanged) {
      await writeWatermarks(watermarks);
    }
    if (succeededCollections.length > 0 || !(await db.settings.get(VERSIONS_KEY))) {
      const nextSeen = mergeSeenVersions(seenVersions, manifest.collections, succeededCollections);
      if (
        succeededCollections.length > 0 ||
        JSON.stringify(nextSeen) !== JSON.stringify(seenVersions)
      ) {
        await writeSeenVersions(nextSeen);
      }
    }

    if (isRateLimited()) return changed;

    if (!hadError && isSyncEnabled()) {
      setStatus({ state: 'idle', lastSync: Date.now(), error: undefined, rateLimited: false, retryAt: undefined });
    } else if (hadError && isSyncEnabled() && status.state === 'syncing') {
      setStatus({
        state: 'error',
        rateLimited: false,
        retryAt: undefined,
        error: status.error ?? 'Pending changes could not sync',
      });
    }
    return changed;
  })().finally(() => {
    if (inFlight === currentRun) inFlight = null;
  });
  inFlight = currentRun;
  return currentRun;
}

async function computeShiftSalesFloorIso(): Promise<string | undefined> {
  const [startRow, closedRow] = await Promise.all([
    db.settings.get('shiftStartTime'),
    db.settings.get('closedShiftReports'),
  ]);
  const closedList = parseClosedShiftReportsRaw(closedRow?.value);
  const candidateMsList = [
    startRow?.value ? Date.parse(String(startRow.value)) : Number.NaN,
    closedList[0]?.startedAt ? Date.parse(String(closedList[0].startedAt)) : Number.NaN,
  ].filter((ms) => Number.isFinite(ms));

  if (candidateMsList.length === 0) return undefined;
  const minCandidate = Math.min(...candidateMsList) - INCREMENTAL_OVERLAP_MS;
  const minAllowed = serverNowMs() - 48 * 60 * 60 * 1000;
  return new Date(Math.max(minAllowed, minCandidate)).toISOString();
}

let shiftSyncInFlight: Promise<{ synced: boolean; error?: string }> | null = null;

/** Pulls latest shift settings FIRST, then fresh active/closed-shift sales, expenses & stock. */
export function syncShiftState(): Promise<{ synced: boolean; error?: string }> {
  if (shiftSyncInFlight) return shiftSyncInFlight;
  shiftSyncInFlight = (async () => {
    if (!isSyncEnabled()) return { synced: false, error: 'Local only' };
    if (isRateLimited()) return { synced: false, error: status.error };

    await syncNow({ collections: ['tableOrders'], manual: true });
    if (isRateLimited()) return { synced: false, error: status.error };

    const salesFloorIso = await computeShiftSalesFloorIso();

    await syncNow({
      collections: ['sales', 'expenses', 'inventory'],
      manual: true,
      salesFloorIso,
    });
    return {
      synced: !isRateLimited() && status.state !== 'error',
      error: status.error,
    };
  })().finally(() => {
    shiftSyncInFlight = null;
  });
  return shiftSyncInFlight;
}

/** Pushes specific shared settings and flushes the version manifest immediately. */
export async function pushShiftSettingsSync(keys: readonly string[], queueIfSignedOut = false): Promise<boolean> {
  if (!queueIfSignedOut && !isSyncEnabled() && !(await hasPriorCloudSync())) return false;
  const cleanKeys = [...new Set(keys)].filter((k) => SYNCED_SETTING_KEYS.has(k));
  if (cleanKeys.length === 0) return true;
  await Promise.all(cleanKeys.map((k) => pushSetting(k, queueIfSignedOut)));
  if (!isSyncEnabled() || isRateLimited()) return false;
  if (pendingDirtyCollections.size > 0 || pendingVoidManifestFlush) {
    await flushVersionManifest();
  }
  const box = await getOutbox();
  const pendingTable = new Set([...(box.upserts.tableOrders ?? []), ...(box.deletes.tableOrders ?? [])]);
  return !isRateLimited() && cleanKeys.every((k) => !pendingTable.has(`${SETTING_PREFIX}${k}`));
}

/**
 * Pushes shift-close settings BEFORE individual sale updates so other devices see the closed shift
 * and updated shift window immediately even if account switch or offline interruption occurs.
 */
export async function pushShiftCloseSync(updatedSaleIds: readonly number[], queueIfSignedOut = false): Promise<boolean> {
  if (!queueIfSignedOut && !isSyncEnabled() && !(await hasPriorCloudSync())) return false;
  const shiftKeys = ['closedShiftReports', 'shiftStartTime', 'shiftOpeningCash', 'shiftOpenedBy'];
  const deltasRow = await db.settings.get('shiftStockDeltas');
  const boxBefore = await getOutbox();
  const snapBefore = await getSnapshot();
  const deltaDocId = `${SETTING_PREFIX}shiftStockDeltas`;
  if (
    deltasRow ||
    (boxBefore.upserts.tableOrders ?? []).includes(deltaDocId) ||
    (boxBefore.deletes.tableOrders ?? []).includes(deltaDocId) ||
    (snapBefore.tableOrders && deltaDocId in snapBefore.tableOrders)
  ) {
    shiftKeys.push('shiftStockDeltas');
  }

  await Promise.all(shiftKeys.map((k) => pushSetting(k, queueIfSignedOut)));
  if (isSyncEnabled() && !isRateLimited() && (pendingDirtyCollections.size > 0 || pendingVoidManifestFlush)) {
    await flushVersionManifest();
  }

  const uniqueIds = [...new Set(updatedSaleIds)].filter((id) => Number.isFinite(id) && id > 0);
  if (uniqueIds.length > 0) {
    await Promise.all(uniqueIds.map((id) => pushSale(id, queueIfSignedOut)));
  }

  if (!isSyncEnabled() || isRateLimited()) return false;
  if (pendingDirtyCollections.size > 0 || pendingVoidManifestFlush) {
    await flushVersionManifest();
  }

  const boxAfter = await getOutbox();
  const pendingTable = new Set([
    ...(boxAfter.upserts.tableOrders ?? []),
    ...(boxAfter.deletes.tableOrders ?? []),
  ]);
  const pendingSales = new Set(boxAfter.upserts.sales ?? []);
  return (
    !isRateLimited() &&
    shiftKeys.every((k) => !pendingTable.has(`${SETTING_PREFIX}${k}`)) &&
    uniqueIds.every((id) => !pendingSales.has(String(id)))
  );
}

/** Awaits in-flight Firestore pushes and flushes the version manifest before clearing auth on logout. */
export async function flushPendingSyncBeforeLogout(timeoutMs = 2500): Promise<void> {
  if (!isSyncEnabled()) return;
  const flushWork = (async () => {
    const waited = new Set<Promise<void>>();
    while (true) {
      const pending = [...pushes.values()].filter((p) => !waited.has(p));
      if (pending.length === 0) break;
      for (const p of pending) waited.add(p);
      await Promise.allSettled(pending);
    }
    if (!isRateLimited() && (pendingDirtyCollections.size > 0 || pendingVoidManifestFlush)) {
      await flushVersionManifest({ keepalive: true });
    }
  })();
  await Promise.race([
    flushWork,
    new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
}

/* ------------------------------------------- leader lease, hooks & scheduler */

const tabId = `t_${Math.random().toString(36).slice(2, 10)}`;

function isTabHidden(): boolean {
  return typeof document !== 'undefined' && document.hidden === true;
}

function tryAcquireLeaderLease(): boolean {
  if (typeof localStorage === 'undefined') return true;
  try {
    const raw = localStorage.getItem(LEADER_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { tabId?: string; expiresAt?: number };
      if (parsed.tabId && parsed.tabId !== tabId && Number(parsed.expiresAt) > Date.now()) {
        return false;
      }
    }
    localStorage.setItem(LEADER_KEY, JSON.stringify({ tabId, expiresAt: Date.now() + LEADER_TTL_MS }));
    return true;
  } catch {
    return true;
  }
}

function releaseLeaderLease(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(LEADER_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as { tabId?: string };
    if (parsed.tabId === tabId) localStorage.removeItem(LEADER_KEY);
  } catch {
    // Ignore malformed lease.
  }
}

let timer: ReturnType<typeof setTimeout> | null = null;
let syncRunning = false;
let syncSessionSeq = 0;
let hooksInstalled = false;
const txPending = new WeakMap<object, Map<string, () => void>>();

function queueAfterCommit(tx: Transaction | undefined, dedupeKey: string, action: () => void): void {
  if (!tx || typeof tx.on !== 'function') {
    setTimeout(() => {
      if (isSyncEnabled()) action();
    }, 0);
    return;
  }
  let jobs = txPending.get(tx);
  if (!jobs) {
    jobs = new Map();
    txPending.set(tx, jobs);
    tx.on('complete', () => {
      const queued = txPending.get(tx);
      txPending.delete(tx);
      if (!queued || !isSyncEnabled()) return;
      for (const fn of queued.values()) fn();
    });
  }
  jobs.set(dedupeKey, action);
}

/** Attaches idempotent Dexie hooks so every local CRUD write pushes immediately to Firestore. */
export function installSyncHooks(): void {
  if (hooksInstalled) return;
  hooksInstalled = true;

  for (const collection of MIRROR_COLLECTIONS) {
    const table = mirrorTable(collection);
    if (!table || typeof table.hook !== 'function') continue;

    table.hook('creating', function (primKey, _obj, transaction) {
      if (remoteApplyDepth > 0 || !isSyncEnabled()) return;
      this.onsuccess = (resolvedKey) => {
        const key = resolvedKey ?? primKey;
        if (key === undefined || key === null) return;
        const id = String(key);
        queueAfterCommit(transaction, `${collection}/${id}`, () => {
          void pushByCollection(collection, id);
        });
      };
    });

    table.hook('updating', function (_mods, primKey, _obj, transaction) {
      if (remoteApplyDepth > 0 || !isSyncEnabled()) return;
      this.onsuccess = () => {
        if (primKey === undefined || primKey === null) return;
        const id = String(primKey);
        queueAfterCommit(transaction, `${collection}/${id}`, () => {
          void pushByCollection(collection, id);
        });
      };
    });

    table.hook('deleting', function (primKey, _obj, transaction) {
      if (remoteApplyDepth > 0 || !isSyncEnabled()) return;
      this.onsuccess = () => {
        if (primKey === undefined || primKey === null) return;
        const id = String(primKey);
        queueAfterCommit(transaction, `${collection}/${id}`, () => {
          void pushByCollection(collection, id);
        });
      };
    });
  }

  if (typeof db.sales?.hook === 'function') {
    db.sales.hook('creating', function (primKey, _obj, transaction) {
      if (remoteApplyDepth > 0 || !isSyncEnabled()) return;
      this.onsuccess = (resolvedKey) => {
        const numKey = Number(resolvedKey ?? primKey);
        if (!Number.isFinite(numKey) || numKey <= 0) return;
        queueAfterCommit(transaction, `sales/${numKey}`, () => {
          void pushSale(numKey);
        });
      };
    });

    db.sales.hook('updating', function (_mods, primKey, _obj, transaction) {
      if (remoteApplyDepth > 0 || !isSyncEnabled()) return;
      this.onsuccess = () => {
        const numKey = Number(primKey);
        if (!Number.isFinite(numKey) || numKey <= 0) return;
        queueAfterCommit(transaction, `sales/${numKey}`, () => {
          void pushSale(numKey);
        });
      };
    });
  }

  // Append/update-only CRM hooks — never delete customers locally or remotely.
  if (typeof db.customers?.hook === 'function') {
    db.customers.hook('creating', function (primKey, obj, transaction) {
      if (remoteApplyDepth > 0 || !isSyncEnabled()) return;
      const fallback = obj?.id || obj?.phone;
      this.onsuccess = (resolvedKey) => {
        const id = String(resolvedKey ?? primKey ?? fallback ?? '').trim();
        if (!id) return;
        queueAfterCommit(transaction, `customers/${id}`, () => {
          void pushCustomer(id);
        });
      };
    });

    db.customers.hook('updating', function (_mods, primKey, obj, transaction) {
      if (remoteApplyDepth > 0 || !isSyncEnabled()) return;
      const fallback = obj?.id || obj?.phone;
      this.onsuccess = () => {
        const id = String(primKey ?? fallback ?? '').trim();
        if (!id) return;
        queueAfterCommit(transaction, `customers/${id}`, () => {
          void pushCustomer(id);
        });
      };
    });
  }

  if (typeof db.settings?.hook === 'function') {
    const scheduleSetting = (key: string, transaction: Transaction | undefined) => {
      if (!SYNCED_SETTING_KEYS.has(key)) return;
      queueAfterCommit(transaction, `tableOrders/${SETTING_PREFIX}${key}`, () => {
        void pushSetting(key);
      });
    };

    db.settings.hook('creating', function (primKey, obj, transaction) {
      if (remoteApplyDepth > 0 || !isSyncEnabled()) return;
      const key = String(primKey ?? obj?.key ?? '');
      this.onsuccess = () => scheduleSetting(key, transaction);
    });

    db.settings.hook('updating', function (_mods, primKey, obj, transaction) {
      if (remoteApplyDepth > 0 || !isSyncEnabled()) return;
      const key = String(primKey ?? obj?.key ?? '');
      this.onsuccess = () => scheduleSetting(key, transaction);
    });

    db.settings.hook('deleting', function (primKey, obj, transaction) {
      if (remoteApplyDepth > 0 || !isSyncEnabled()) return;
      const key = String(primKey ?? obj?.key ?? '');
      this.onsuccess = () => scheduleSetting(key, transaction);
    });
  }
}

function nextPollDelayMs(): number {
  if (isRateLimited()) {
    return Math.max(1_000, rateLimitUntil - Date.now() + 500);
  }
  const idleFor = Date.now() - lastActivityAt;
  return idleFor >= IDLE_AFTER_MS ? IDLE_POLL_MS : ACTIVE_POLL_MS;
}

function scheduleNextPoll(): void {
  if (!syncRunning) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void runScheduledPoll();
  }, nextPollDelayMs());
}

async function runScheduledPoll(): Promise<void> {
  if (!syncRunning) return;
  if (!isTabHidden() && tryAcquireLeaderLease()) {
    await syncNow({ mode: 'poll' });
  }
  scheduleNextPoll();
}

function wakeIfStale(): void {
  if (isTabHidden() || isRateLimited()) return;
  if (status.lastSync && Date.now() - status.lastSync < WAKE_MIN_INTERVAL_MS) return;
  if (!tryAcquireLeaderLease()) return;
  void syncNow({ mode: 'poll' });
}

function wake(): void {
  if (isTabHidden() || isRateLimited()) return;
  if (!tryAcquireLeaderLease()) return;
  void syncNow({ mode: 'poll' });
}

function handleVisibilityChange(): void {
  if (isTabHidden()) {
    if (pendingDirtyCollections.size > 0 || pendingVoidManifestFlush) {
      void flushVersionManifest({ keepalive: true });
    }
    return;
  }
  wakeIfStale();
}

function handlePageHide(): void {
  if (pendingDirtyCollections.size > 0 || pendingVoidManifestFlush) {
    void flushVersionManifest({ keepalive: true });
  }
  releaseLeaderLease();
}

export function startSync(): void {
  if (syncRunning) return;
  if (!isSyncEnabled()) {
    setStatus({ state: 'off', rateLimited: false, retryAt: undefined });
    return;
  }
  installSyncHooks();
  syncRunning = true;
  tier2Initialized = false;
  lastActivityAt = Date.now();
  const sessionSeq = ++syncSessionSeq;

  scheduleNextPoll();

  if (typeof window !== 'undefined') {
    window.addEventListener('online', wake);
    window.addEventListener('focus', wakeIfStale);
    window.addEventListener('pagehide', handlePageHide);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange);
  }

  void (async () => {
    const [hasSnap, hasVer] = await Promise.all([db.settings.get(SNAPSHOT_KEY), db.settings.get(VERSIONS_KEY)]);
    if (!syncRunning || sessionSeq !== syncSessionSeq) return;
    if (isTabHidden()) return;
    const returningDevice = Boolean(hasSnap?.value && hasVer?.value);
    if (returningDevice) {
      await syncNow({ mode: 'poll', reconcileShift: true });
    } else {
      await syncNow({ mode: 'full', includeTier2: true });
    }
  })();
}

export function stopSync(): void {
  syncRunning = false;
  syncSessionSeq += 1;
  if (timer) clearTimeout(timer);
  timer = null;
  if (manifestTimer) clearTimeout(manifestTimer);
  manifestTimer = null;
  if (isSyncEnabled() && !isRateLimited() && (pendingDirtyCollections.size > 0 || pendingVoidManifestFlush)) {
    void flushVersionManifest({ keepalive: true });
  }
  if (typeof window !== 'undefined') {
    window.removeEventListener('online', wake);
    window.removeEventListener('focus', wakeIfStale);
    window.removeEventListener('pagehide', handlePageHide);
  }
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', handleVisibilityChange);
  }
  releaseLeaderLease();
}

/* -------------------------------------------------------------------- push */

const pushes = new Map<string, Promise<void>>();
const lastSentSig = new Map<string, string>();
let pushEpoch = 0;
const recentlyPushed = new Map<string, number>();

function recordPushTouch(key: string): void {
  recentlyPushed.set(key, ++pushEpoch);
  if (recentlyPushed.size > 500) {
    const oldest = recentlyPushed.keys().next().value;
    if (oldest !== undefined) recentlyPushed.delete(oldest);
  }
}

let activePushSlots = 0;
const pushSlotWaiters: Array<() => void> = [];

async function withPushSlot<T>(task: () => Promise<T>, priority = false): Promise<T> {
  if (activePushSlots >= MAX_ACTIVE_PUSHES) {
    await new Promise<void>((resolve) => {
      if (priority) pushSlotWaiters.unshift(resolve);
      else pushSlotWaiters.push(resolve);
    });
  }
  activePushSlots += 1;
  try {
    return await task();
  } finally {
    activePushSlots -= 1;
    const nextWaiter = pushSlotWaiters.shift();
    if (nextWaiter) nextWaiter();
  }
}

/** Serialises pushes per document and caps global concurrent Firestore writes to avoid 429 bursts. */
function enqueue(key: string, task: () => Promise<void>, priority = false): Promise<void> {
  recordPushTouch(key);
  const previous = pushes.get(key) ?? Promise.resolve();
  const next = previous.then(() => withPushSlot(task, priority)).catch(() => undefined);
  pushes.set(key, next);
  void next.finally(() => {
    recordPushTouch(key);
    if (pushes.get(key) === next) pushes.delete(key);
  });
  return next;
}

async function rememberPush(collection: string, id: string, response: any): Promise<void> {
  if (!response?.updateTime) return;
  recordServerClockFromIso(response.updateTime);
  const snap = await getSnapshot();
  snap[collection] = { ...(snap[collection] ?? {}), [id]: response.updateTime };
  await writeSnapshot(snap);
}

async function forgetPush(collection: string, id: string): Promise<void> {
  const snap = await getSnapshot();
  if (snap[collection] && id in snap[collection]) {
    const nextCol = { ...snap[collection] };
    delete nextCol[id];
    snap[collection] = nextCol;
    await writeSnapshot(snap);
  }
}

function stripOversizedImages(payload: Record<string, unknown>): void {
  for (const field of ['imageUrl', 'receiptImage'] as const) {
    if (typeof payload[field] === 'string' && (payload[field] as string).length > MAX_SYNCED_IMAGE_BYTES) {
      delete payload[field];
    }
  }
}

async function hasPriorCloudSync(): Promise<boolean> {
  const row = await db.settings.get(SNAPSHOT_KEY);
  return Boolean(row?.value);
}

function pushMirrorDoc(collection: MirrorCollection, id: string): Promise<void> {
  const queueKey = `${collection}/${id}`;
  const enabledAtCall = isSyncEnabled();
  return enqueue(queueKey, async () => {
    if (!isSyncEnabled() && !enabledAtCall && !(await hasPriorCloudSync())) return;
    const table = mirrorTable(collection);
    if (!table) return;

    const lookupKey = localMirrorKey(collection, id);
    const row = lookupKey === null ? undefined : await table.get(lookupKey);
    if (!isSyncEnabled()) {
      await markOutbox(collection, id, row ? 'upsert' : 'delete');
      return;
    }

    const box = await getOutbox();

    if (!row) {
      const pendingDel = (box.deletes[collection] ?? []).includes(id);
      if (lastSentSig.get(queueKey) === '__DELETED__' && !pendingDel) return;
      await markOutbox(collection, id, 'delete');
      const res = await rest('DELETE', url(`${collection}/${encodeURIComponent(id)}`));
      if (res !== null) {
        lastSentSig.set(queueKey, '__DELETED__');
        await clearOutbox(collection, id, 'delete');
        await forgetPush(collection, id);
        markCollectionDirty(collection);
      }
      return;
    }

    const payload: Record<string, unknown> = { ...row };
    if (collection === 'menu') {
      const recipes = await db.recipes.where('menuItemId').equals(id).toArray();
      payload.recipes = recipes.map((r) => ({ inventoryId: r.inventoryId, qtyRequired: r.qtyRequired }));
    }
    stripOversizedImages(payload);

    const sig = JSON.stringify(payload);
    const pendingUp = (box.upserts[collection] ?? []).includes(id);
    if (lastSentSig.get(queueKey) === sig && !pendingUp) return;

    await markOutbox(collection, id, 'upsert');
    const res = await rest(
      'PATCH',
      url(`${collection}/${encodeURIComponent(id)}`),
      { fields: encodeFields(payload) },
      collection === 'auditLogs' ? { suppressErrorOn403: true } : undefined,
    );
    if (res !== null) {
      if (res.__forbidden && collection === 'auditLogs') {
        lastSentSig.set(queueKey, sig);
        await clearOutbox('auditLogs', id, 'upsert');
        return;
      }
      lastSentSig.set(queueKey, sig);
      await clearOutbox(collection, id, 'upsert');
      await rememberPush(collection, id, res);
      markCollectionDirty(collection);
    }
  });
}

export function pushMenu(id: string): Promise<void> {
  return pushMirrorDoc('menu', id);
}

export function pushCategory(id: string): Promise<void> {
  return pushMirrorDoc('categories', id);
}

export function pushInventory(id: string): Promise<void> {
  return pushMirrorDoc('inventory', id);
}

/** Syncs a shared shop setting document under `tableOrders/setting_<key>`. */
export function pushSetting(key: string, forceQueue = false): Promise<void> {
  if (!SYNCED_SETTING_KEYS.has(key)) return Promise.resolve();
  const docId = `${SETTING_PREFIX}${key}`;
  const queueKey = `tableOrders/${docId}`;
  const priority = SHIFT_SETTING_KEYS.has(key);
  const enabledAtCall = isSyncEnabled() || forceQueue;
  return enqueue(queueKey, async () => {
    if (!isSyncEnabled() && !enabledAtCall && !(await hasPriorCloudSync())) return;
    const row = await db.settings.get(key);
    if (!isSyncEnabled()) {
      await markOutbox('tableOrders', docId, row ? 'upsert' : 'delete');
      return;
    }

    const box = await getOutbox();

    if (!row) {
      const pendingDel = (box.deletes.tableOrders ?? []).includes(docId);
      if (lastSentSig.get(queueKey) === '__DELETED__' && !pendingDel) return;
      await markOutbox('tableOrders', docId, 'delete');
      const res = await rest('DELETE', url(`tableOrders/${encodeURIComponent(docId)}`));
      if (res !== null) {
        lastSentSig.set(queueKey, '__DELETED__');
        await clearOutbox('tableOrders', docId, 'delete');
        await forgetPush('tableOrders', docId);
        markCollectionDirty('tableOrders');
      }
      return;
    }

    const payload = { key: row.key, value: row.value };
    const sig = JSON.stringify(payload);
    const pendingUp = (box.upserts.tableOrders ?? []).includes(docId);
    if (lastSentSig.get(queueKey) === sig && !pendingUp) return;

    await markOutbox('tableOrders', docId, 'upsert');
    const res = await rest('PATCH', url(`tableOrders/${encodeURIComponent(docId)}`), {
      fields: encodeFields({ ...payload, updatedAt: new Date().toISOString() }),
    });
    if (res !== null) {
      lastSentSig.set(queueKey, sig);
      await clearOutbox('tableOrders', docId, 'upsert');
      await rememberPush('tableOrders', docId, res);
      markCollectionDirty('tableOrders');
    }
  }, priority);
}

/** Pushes a new sale (`POST`) or updates an existing cloud sale (`PATCH`, e.g. KDS status, refund, lockedCost). */
export function pushSale(localId: number, forceQueue = false): Promise<void> {
  const queueKey = `sales/${localId}`;
  const enabledAtCall = isSyncEnabled() || forceQueue;
  return enqueue(queueKey, async () => {
    if (!isSyncEnabled() && !enabledAtCall && !(await hasPriorCloudSync())) return;
    const sale = await db.sales.get(localId);
    if (!sale) {
      await clearOutbox('sales', String(localId), 'upsert');
      return;
    }
    if (!isSyncEnabled()) {
      await markOutbox('sales', String(localId), 'upsert');
      return;
    }

    const watermarks = await getWatermarks();
    const wmMs = watermarks.sales ? Date.parse(watermarks.sales) : Number.NaN;
    const nowMs = serverNowMs();
    const createdMs = Date.parse(String(sale.createdAt ?? sale.timestamp ?? ''));
    const shiftStartRow = typeof db.settings?.get === 'function' ? await db.settings.get('shiftStartTime') : undefined;
    const shiftStartMs = shiftStartRow?.value ? Date.parse(String(shiftStartRow.value)) : Number.NaN;
    let floorMs = nowMs;
    if (Number.isFinite(wmMs) && wmMs >= floorMs) floorMs = wmMs + 1000;
    if (Number.isFinite(createdMs) && createdMs > floorMs && createdMs - nowMs <= 24 * 60 * 60 * 1000) {
      floorMs = createdMs;
    }
    if (Number.isFinite(shiftStartMs) && shiftStartMs >= floorMs && shiftStartMs - nowMs <= 24 * 60 * 60 * 1000) {
      floorMs = shiftStartMs + 1000;
    }
    const safeUpdatedAt = new Date(floorMs).toISOString();

    const { id: _id, cloudId, ...payload } = sale;
    const bodyPayload = {
      ...payload,
      localId: sale.localId ?? localId,
      orderNumber: sale.orderNumber ?? getSaleOrderNumber({ ...sale, id: localId }),
      createdAt: sale.createdAt ?? sale.timestamp,
      updatedAt: safeUpdatedAt,
    };
    const sig = JSON.stringify({ ...payload, cloudId: cloudId ?? '' });
    const box = await getOutbox();
    const pendingUp = (box.upserts.sales ?? []).includes(String(localId));
    if (cloudId && lastSentSig.get(queueKey) === sig && !pendingUp) return;

    await markOutbox('sales', String(localId), 'upsert');

    if (cloudId) {
      recordPushTouch(`sales/${cloudId}`);
      const response = await rest('PATCH', url(`sales/${encodeURIComponent(cloudId)}`), {
        fields: encodeFields(bodyPayload),
      });
      if (!response) return;
      recordPushTouch(`sales/${cloudId}`);
      lastSentSig.set(queueKey, sig);
      await clearOutbox('sales', String(localId), 'upsert');
      await rememberPush('sales', cloudId, response);
      markCollectionDirty('sales');
      return;
    }

    const response = await rest('POST', url('sales'), {
      fields: encodeFields(bodyPayload),
    });
    const newCloudId = response?.name ? documentId(response.name) : null;
    if (!newCloudId) return;
    recordPushTouch(`sales/${newCloudId}`);
    lastSentSig.set(queueKey, JSON.stringify({ ...payload, cloudId: newCloudId }));
    await clearOutbox('sales', String(localId), 'upsert');
    await runAsRemoteApply(() => db.sales.update(localId, { cloudId: newCloudId }));
    await rememberPush('sales', newCloudId, response);
    markCollectionDirty('sales');
  });
}

export function pushOrder(order: OnlineOrder): Promise<void> | void {
  if (!order.cloudId) return;
  const cloudId = order.cloudId;
  return enqueue(`onlineOrders/${cloudId}`, async () => {
    if (!isSyncEnabled()) return;
    const current = order.id !== undefined ? ((await db.onlineOrders.get(order.id)) ?? order) : order;
    if (!current?.cloudId) return;
    const patch = localOrderPatch(current);
    const trackOutbox = current.id !== undefined;
    if (trackOutbox) await markOutbox('onlineOrders', cloudId, 'upsert');
    const res = await rest('PATCH', url(`onlineOrders/${encodeURIComponent(cloudId)}`, Object.keys(patch)), {
      fields: encodeFields(patch),
    });
    if (res !== null) {
      if (trackOutbox) await clearOutbox('onlineOrders', cloudId, 'upsert');
      await rememberPush('onlineOrders', cloudId, res);
      markCollectionDirty('onlineOrders');
    }
  });
}

/** Syncs a permanent customer CRM record up to `/customers/{phone}` (never issues deletes). */
export function pushCustomer(phoneId: string): Promise<void> {
  if (typeof db.customers?.get !== 'function') return Promise.resolve();
  const cleanId = normalizePhone(phoneId) || String(phoneId || '').trim();
  if (!cleanId || /^__.*__$/.test(cleanId)) return Promise.resolve();
  const queueKey = `customers/${cleanId}`;
  const enabledAtCall = isSyncEnabled();

  return enqueue(queueKey, async () => {
    if (!isSyncEnabled() && !enabledAtCall && !(await hasPriorCloudSync())) return;
    const row = (await db.customers.get(cleanId)) ?? (await db.customers.get(phoneId));
    if (!row) {
      await clearOutbox('customers', cleanId, 'upsert');
      return;
    }
    if (!isSyncEnabled()) {
      await markOutbox('customers', cleanId, 'upsert');
      return;
    }

    const payload: Record<string, unknown> = {
      ...row,
      id: cleanId,
      phone: normalizePhone(row.phone || cleanId) || cleanId,
      updatedAt: row.updatedAt || new Date().toISOString(),
    };
    const sig = JSON.stringify(payload);
    const box = await getOutbox();
    const pendingUp = (box.upserts.customers ?? []).includes(cleanId);
    if (lastSentSig.get(queueKey) === sig && !pendingUp) return;

    await markOutbox('customers', cleanId, 'upsert');
    const response = await rest('PATCH', url(`customers/${encodeURIComponent(cleanId)}`), {
      fields: encodeFields(payload),
    });
    if (!response) return;
    lastSentSig.set(queueKey, sig);
    await clearOutbox('customers', cleanId, 'upsert');
    await rememberPush('customers', cleanId, response);
    markCollectionDirty('customers');
  });
}

/**
 * Legacy-compatible soft-void propagator: records a void tombstone without ever deleting
 * the Firestore `/sales` document so all historical orders remain archived across terminals.
 */
export function deleteSale(cloudId: string): Promise<void> {
  const queueKey = `sales/del/${cloudId}`;
  return enqueue(queueKey, async () => {
    if (!isSyncEnabled()) {
      await clearOutbox('sales', cloudId, 'delete');
      return;
    }
    const existing = await db.sales.where('cloudId').equals(cloudId).first();
    if (existing?.id && !existing.voided) {
      const now = new Date().toISOString();
      await runAsRemoteApply(() =>
        db.sales.update(existing.id!, {
          voided: true,
          voidedAt: existing.voidedAt ?? now,
          voidReason: existing.voidReason ?? 'VOIDED',
          updatedAt: now,
        }),
      );
    }
    lastSentSig.set(queueKey, '__VOIDED__');
    await clearOutbox('sales', cloudId, 'delete');
    await recordLocalVoid(cloudId);
    pendingVoidManifestFlush = true;
    pendingDirtyCollections.add('sales');
    lastActivityAt = Date.now();
    await flushVersionManifest();
  });
}

/**
 * Performs an explicit full paginated pull of all archived cloud sales and customers
 * (bypassing incremental watermarks) and reconciles CRM profiles non-destructively.
 */
export async function syncFullHistory(): Promise<{
  salesPulled: number;
  customersPulled: number;
  ok: boolean;
}> {
  if (!isSyncEnabled() || isRateLimited()) {
    return { salesPulled: 0, customersPulled: 0, ok: false };
  }

  await flushOutbox();
  if (isRateLimited()) return { salesPulled: 0, customersPulled: 0, ok: false };

  const [salesMeta, customersMeta] = await Promise.all([
    metadata('sales'),
    metadata('customers'),
  ]);
  if (salesMeta === null && customersMeta === null) {
    return { salesPulled: 0, customersPulled: 0, ok: false };
  }

  const snap = await getSnapshot();
  const watermarks = await getWatermarks();
  const box = await getOutbox();
  let salesPulled = 0;
  let customersPulled = 0;

  if (salesMeta) {
    const protectedSales = new Set<string>([
      ...(box.upserts.sales ?? []),
      ...(box.deletes.sales ?? []),
      ...inFlightKeys('sales'),
    ]);
    const prevSalesSnap = snap.sales ?? {};
    for (const doc of salesMeta.docs) {
      const id = documentId(doc.name);
      if (!doc.fields || protectedSales.has(id)) continue;
      const existing = await db.sales.where('cloudId').equals(id).first();
      const time = salesMeta.times[id] ?? '';
      if (!existing || prevSalesSnap[id] !== time) {
        await applySale(doc, time);
        salesPulled++;
      }
    }
    snap.sales = mergePulledSnapshot(salesMeta.times, snap.sales, protectedSales);
    watermarks.sales = maxIsoStamp(salesMeta.docs, 'updatedAt', watermarks.sales);
  }

  if (customersMeta && typeof db.customers?.toArray === 'function') {
    const protectedCustomers = new Set<string>([
      ...(box.upserts.customers ?? []),
      ...(box.deletes.customers ?? []),
      ...inFlightKeys('customers'),
    ]);
    const prevCustSnap = snap.customers ?? {};
    for (const doc of customersMeta.docs) {
      const id = documentId(doc.name);
      if (!doc.fields || protectedCustomers.has(id)) continue;
      const phoneId = normalizePhone(id) || id;
      const existing = await db.customers.get(phoneId);
      const time = customersMeta.times[id] ?? '';
      if (!existing || prevCustSnap[id] !== time) {
        await applyCustomerDoc(doc, time);
        customersPulled++;
      }
    }
    const localCustomers = await db.customers.toArray();
    const localOnlyIds = localCustomers
      .map((c) => normalizePhone(c.phone || c.id) || c.id)
      .filter((id) => Boolean(id) && !(id in customersMeta.times) && !protectedCustomers.has(id));
    if (localOnlyIds.length > 0) {
      await runWithConcurrency(localOnlyIds, PULL_CONCURRENCY, (id) => pushCustomer(id));
    }
    snap.customers = mergePulledSnapshot(customersMeta.times, snap.customers, protectedCustomers);
    watermarks.customers = maxIsoStamp(customersMeta.docs, 'updatedAt', watermarks.customers);
  }

  await reconcileCustomersFromSales().catch(() => 0);
  await writeSnapshot(snap);
  await writeWatermarks(watermarks);
  setStatus({ state: 'idle', lastSync: Date.now(), error: undefined, rateLimited: false, retryAt: undefined });
  return { salesPulled, customersPulled, ok: true };
}

export function pushStock(ids: Iterable<string>): void {
  for (const id of ids) void pushInventory(id);
}
