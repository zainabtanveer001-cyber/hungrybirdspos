import type { Customer, OnlineOrder, OnlineOrderStatus, Sale } from './db/types';

// Firestore REST values are typed wrappers; everything the POS owns is plain JSON.
// Pure (no db, no network) so the mapping can be unit-tested without IndexedDB.

export type FirestoreFields = Record<string, unknown>;

export function decodeValue(value: any): any {
  if (!value || typeof value !== 'object') return undefined;
  if ('nullValue' in value) return null;
  if ('stringValue' in value) return value.stringValue;
  if ('booleanValue' in value) return Boolean(value.booleanValue);
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('timestampValue' in value) return value.timestampValue;
  if ('referenceValue' in value) return value.referenceValue;
  if ('arrayValue' in value) return (value.arrayValue.values ?? []).map(decodeValue);
  if ('mapValue' in value) return decodeFields(value.mapValue.fields ?? {});
  return undefined;
}

export function decodeFields(fields: FirestoreFields): Record<string, any> {
  return Object.fromEntries(Object.entries(fields ?? {}).map(([key, value]) => [key, decodeValue(value)]));
}

export function encodeValue(value: unknown): any {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return { nullValue: null };
    return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  }
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encodeValue) } };
  if (typeof value === 'object') return { mapValue: { fields: encodeFields(value as Record<string, unknown>) } };
  return { nullValue: null };
}

/** Undefined fields are dropped: Firestore would reject them as null writes. */
export function encodeFields(values: Record<string, unknown>): FirestoreFields {
  return Object.fromEntries(
    Object.entries(values)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, encodeValue(value)]),
  );
}

export function documentId(name: string): string {
  return name.slice(name.lastIndexOf('/') + 1);
}

export function toIso(value: unknown): string | undefined {
  if (!value) return undefined;
  const parsed = new Date(value as string);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

/** Milliseconds since epoch, or 0 for a missing/unparseable stamp. */
export function stampMs(value: unknown): number {
  const iso = toIso(value);
  return iso ? Date.parse(iso) : 0;
}

/**
 * The POS may only update an order — create and delete are 403 in the deployed
 * rules, because the website owns that collection.
 */
const CLOUD_TIMESTAMP: Partial<Record<OnlineOrderStatus, [keyof OnlineOrder, string]>> = {
  ACCEPTED: ['acceptedAt', 'acceptedAt'],
  PREPARING: ['preparingAt', 'preparingAt'],
  OUT_FOR_DELIVERY: ['dispatchedAt', 'out_for_deliveryAt'],
  COMPLETED: ['completedAt', 'completedAt'],
  REJECTED: ['rejectedAt', 'rejectedAt'],
};

const ORDER_TYPES = ['DINE_IN', 'TAKEAWAY', 'DELIVERY'] as const;

export function cloudOrderToLocal(cloudId: string, data: Record<string, any>): OnlineOrder {
  const order: OnlineOrder = {
    cloudId,
    createdAt: toIso(data.createdAt) ?? new Date().toISOString(),
    customer: {
      name: data.customer?.name || '',
      phone: data.customer?.phone || '',
      address: data.customer?.address || '',
    },
    orderType: ORDER_TYPES.includes(data.orderType) ? data.orderType : 'DELIVERY',
    items: (data.items || []).map((line: any, index: number) => {
      const menuItemId = String(line.menuItemId || line.id || '');
      return {
        id: menuItemId || `CUSTOM_${index}`,
        menuItemId,
        name: line.name || 'Item',
        price: Number(line.price) || 0,
        qty: Number(line.qty) || 1,
      };
    }),
    total: Number(data.total) || 0,
    status: (data.status || 'PENDING') as OnlineOrderStatus,
  };
  if (Number(data.deliveryCharge) > 0) order.deliveryCharge = Number(data.deliveryCharge);
  if (Number(data.discountPercent) > 0) order.discountPercent = Number(data.discountPercent);
  if (Number(data.discountAmount) > 0) order.discountAmount = Number(data.discountAmount);
  for (const [local, cloud] of Object.values(CLOUD_TIMESTAMP)) {
    const iso = toIso(data[cloud]);
    if (iso) (order as any)[local] = iso;
  }
  if (data.rejectionReason) order.rejectReason = String(data.rejectionReason);
  if (data.riderName) order.riderName = String(data.riderName);
  if (data.eta) order.eta = String(data.eta);
  if (data.note) order.note = String(data.note);
  if (Number(data.saleId)) order.saleId = Number(data.saleId);
  return order;
}

/** Masked PATCH payload: only the lifecycle fields the POS is allowed to touch. */
export function localOrderPatch(order: OnlineOrder): Record<string, unknown> {
  const patch: Record<string, unknown> = { status: order.status };
  const timestamp = CLOUD_TIMESTAMP[order.status];
  if (timestamp) {
    const [localField, cloudField] = timestamp;
    const iso = toIso(order[localField]);
    if (iso) patch[cloudField] = iso;
  }
  if (order.rejectReason) patch.rejectionReason = order.rejectReason;
  if (order.riderName) patch.riderName = order.riderName;
  if (order.eta) patch.eta = order.eta;
  if (order.saleId) patch.saleId = order.saleId;
  return patch;
}

export function cloudSaleToLocal(cloudId: string, data: Record<string, any>): Sale {
  const localId = Number(data.localId) || undefined;
  const orderNumber =
    typeof data.orderNumber === 'string' && data.orderNumber.trim()
      ? data.orderNumber.trim()
      : localId
        ? `HBR-${localId}`
        : undefined;
  return {
    ...data,
    id: undefined,
    cloudId,
    localId,
    ...(orderNumber ? { orderNumber } : {}),
    ...(typeof data.shiftId === 'string' && data.shiftId.trim() ? { shiftId: data.shiftId.trim() } : {}),
    ...(data.voided !== undefined ? { voided: Boolean(data.voided) } : {}),
    ...(data.voidedAt ? { voidedAt: toIso(data.voidedAt) ?? String(data.voidedAt) } : {}),
    ...(data.voidedBy ? { voidedBy: String(data.voidedBy) } : {}),
    ...(data.voidReason === 'VOIDED' || data.voidReason === 'REPLACED_BY_EDIT'
      ? { voidReason: data.voidReason }
      : {}),
    timestamp: toIso(data.createdAt) ?? toIso(data.timestamp) ?? new Date().toISOString(),
  } as Sale;
}

/**
 * Merges two CRM customer snapshots without ever discarding a saved profile, name,
 * visit history, or higher cumulative order/point metrics.
 */
export function mergeCustomerRecords(
  local: Partial<Customer> | undefined,
  remote: Partial<Customer>,
  fallbackStamp?: string,
): Customer {
  const digits = String(remote.phone || remote.id || local?.phone || local?.id || '').replace(/\D/g, '');
  const id = String(remote.id || local?.id || digits).trim();
  const phone = digits || String(remote.phone || local?.phone || id).trim();

  const localUpdated = stampMs(local?.updatedAt);
  const remoteUpdated = stampMs(remote.updatedAt) || stampMs(fallbackStamp);
  const remoteName = String(remote.name || '').trim();
  const localName = String(local?.name || '').trim();
  const name =
    remoteName && localName
      ? remoteUpdated >= localUpdated
        ? remoteName
        : localName
      : remoteName || localName;

  const remoteAddress = String(remote.address || '').trim();
  const localAddress = String(local?.address || '').trim();
  const address =
    remoteAddress && localAddress
      ? remoteUpdated >= localUpdated
        ? remoteAddress
        : localAddress
      : remoteAddress || localAddress || undefined;

  const localLastVisit = stampMs(local?.lastVisit);
  const remoteLastVisit = stampMs(remote.lastVisit);
  const lastVisit =
    remoteLastVisit >= localLastVisit
      ? toIso(remote.lastVisit) ?? local?.lastVisit
      : toIso(local?.lastVisit) ?? remote.lastVisit;

  const localCreated = stampMs(local?.createdAt);
  const remoteCreated = stampMs(remote.createdAt);
  let createdAt = new Date().toISOString();
  if (localCreated && remoteCreated) {
    createdAt =
      localCreated <= remoteCreated
        ? toIso(local?.createdAt) ?? String(local?.createdAt)
        : toIso(remote.createdAt) ?? String(remote.createdAt);
  } else if (localCreated) {
    createdAt = toIso(local?.createdAt) ?? String(local?.createdAt);
  } else if (remoteCreated) {
    createdAt = toIso(remote.createdAt) ?? String(remote.createdAt);
  } else if (toIso(fallbackStamp)) {
    createdAt = toIso(fallbackStamp)!;
  }

  const maxUpdatedMs = Math.max(localUpdated, remoteUpdated);
  const updatedAt = maxUpdatedMs > 0 ? new Date(maxUpdatedMs).toISOString() : new Date().toISOString();

  const totalOrders = Math.max(Number(local?.totalOrders) || 0, Number(remote.totalOrders) || 0);
  const localRes = typeof local?.googleResourceName === 'string' ? local.googleResourceName.trim() : '';
  const remoteRes = typeof remote.googleResourceName === 'string' ? remote.googleResourceName.trim() : '';
  const googleResourceName =
    remoteRes && localRes
      ? remoteUpdated >= localUpdated
        ? remoteRes
        : localRes
      : remoteRes || localRes || undefined;

  const localEtag = typeof local?.googleEtag === 'string' ? local.googleEtag.trim() : '';
  const remoteEtag = typeof remote.googleEtag === 'string' ? remote.googleEtag.trim() : '';
  const googleEtag =
    remoteEtag && localEtag
      ? remoteUpdated >= localUpdated
        ? remoteEtag
        : localEtag
      : remoteEtag || localEtag || undefined;

  const localSource = local?.source;
  const remoteSource = remote.source;
  let source =
    remoteSource && localSource
      ? remoteUpdated >= localUpdated
        ? remoteSource
        : localSource
      : remoteSource || localSource;
  if (!source && totalOrders > 0) source = 'POS';

  return {
    id,
    phone,
    name,
    ...(address ? { address } : {}),
    totalOrders,
    totalSpent: Math.max(Number(local?.totalSpent) || 0, Number(remote.totalSpent) || 0),
    loyaltyPoints: Math.max(Number(local?.loyaltyPoints) || 0, Number(remote.loyaltyPoints) || 0),
    ...(lastVisit ? { lastVisit } : {}),
    ...(googleResourceName ? { googleResourceName } : {}),
    ...(googleEtag ? { googleEtag } : {}),
    ...(source ? { source } : {}),
    createdAt,
    updatedAt,
  };
}

export interface MirrorReconcileInput {
  remoteIds: Iterable<string>;
  /** Previously synced remote IDs from `sync.snapshot`, or `undefined` if never synced yet. */
  seenIds: Iterable<string> | undefined;
  /** All primary keys currently stored in local IndexedDB for this collection. */
  localIds: Iterable<string>;
  /** Local IDs with an unsynced create/update still queued for push (must never be pruned). */
  pendingUpsertIds?: Iterable<string>;
}

export interface MirrorReconcileResult {
  /** Local IDs that should be deleted because they no longer exist in the cloud. */
  toDelete: string[];
  /**
   * True only on first-ever sync (`seenIds === undefined`) when the cloud collection is
   * completely empty (`remoteIds` empty) while the device has local rows to seed the cloud.
   */
  shouldBootstrapCloud: boolean;
}

/**
 * Computes which local rows to prune when mirroring an authoritative cloud collection
 * (`categories`, `menu`, `inventory`). Unlike snapshot-only diffing, this also removes
 * stale local-only rows (such as pre-seeded default categories) on other devices once
 * the cloud collection is authoritative, while protecting any unsynced local writes.
 */
export function reconcileMirrorCollection({
  remoteIds,
  seenIds,
  localIds,
  pendingUpsertIds = [],
}: MirrorReconcileInput): MirrorReconcileResult {
  const remote = new Set(remoteIds);
  const local = new Set(localIds);
  const pending = new Set(pendingUpsertIds);

  if (seenIds === undefined && remote.size === 0) {
    return { toDelete: [], shouldBootstrapCloud: local.size > 0 };
  }

  const candidates = new Set<string>(local);
  if (seenIds !== undefined) {
    for (const id of seenIds) candidates.add(id);
  }

  const toDelete: string[] = [];
  for (const id of candidates) {
    if (!remote.has(id) && !pending.has(id)) {
      toDelete.push(id);
    }
  }
  return { toDelete, shouldBootstrapCloud: false };
}

/**
 * Merges freshly pulled remote timestamps into the local snapshot without clobbering
 * IDs that were concurrently pushed or deleted while the pull request was in flight.
 */
export function mergePulledSnapshot(
  remote: Record<string, string>,
  current: Record<string, string> | undefined,
  protectedIds: Iterable<string>,
): Record<string, string> {
  const next: Record<string, string> = { ...remote };
  for (const id of protectedIds) {
    if (current && id in current) {
      next[id] = current[id];
    } else {
      delete next[id];
    }
  }
  return next;
}

export type SyncVersionsMap = Record<string, Record<string, string>>;

/** Parses `tableOrders/sync_versions_v1` into per-collection device stamps and voided sale tombstones. */
export function parseSyncVersionsDoc(doc: any): { collections: SyncVersionsMap; voidedSaleIds: string[] } {
  if (!doc?.fields || typeof doc.fields !== 'object') {
    return { collections: {}, voidedSaleIds: [] };
  }
  const decoded = decodeFields(doc.fields);
  const collections: SyncVersionsMap = {};
  const voidSet = new Set<string>();

  for (const [key, value] of Object.entries(decoded)) {
    if (key.startsWith('c_') && value && typeof value === 'object' && !Array.isArray(value)) {
      const colName = key.slice(2);
      const deviceStamps: Record<string, string> = {};
      for (const [deviceId, stamp] of Object.entries(value)) {
        if (typeof stamp === 'string') deviceStamps[deviceId] = stamp;
      }
      collections[colName] = deviceStamps;
    } else if (key === 'v_voids' && value && typeof value === 'object' && !Array.isArray(value)) {
      for (const rawList of Object.values(value)) {
        let parsed: unknown = rawList;
        if (typeof rawList === 'string') {
          try {
            parsed = JSON.parse(rawList);
          } catch {
            parsed = null;
          }
        }
        if (Array.isArray(parsed)) {
          for (const id of parsed) {
            if (typeof id === 'string' && id) voidSet.add(id);
          }
        }
      }
    }
  }

  return { collections, voidedSaleIds: [...voidSet] };
}

/** Returns collections modified by any remote device (`deviceId !== selfDeviceId`) since `seen`. */
export function diffRemoteVersions(
  remote: SyncVersionsMap,
  seen: SyncVersionsMap,
  selfDeviceId: string,
  collections: readonly string[],
): string[] {
  const dirty: string[] = [];
  for (const collection of collections) {
    const remoteMap = remote[collection];
    if (!remoteMap) continue;
    const seenMap = seen[collection] ?? {};
    for (const [deviceId, stamp] of Object.entries(remoteMap)) {
      if (deviceId === selfDeviceId) continue;
      if (stamp !== seenMap[deviceId]) {
        dirty.push(collection);
        break;
      }
    }
  }
  return dirty;
}

/** Updates seen per-collection remote versions only for collections that were pulled cleanly. */
export function mergeSeenVersions(
  seen: SyncVersionsMap,
  remote: SyncVersionsMap,
  syncedCollections: Iterable<string>,
): SyncVersionsMap {
  const next: SyncVersionsMap = { ...seen };
  for (const collection of syncedCollections) {
    next[collection] = { ...(remote[collection] ?? {}) };
  }
  return next;
}

/** Computes 429 cooldown duration (exponential 30s -> 300s, honoring `Retry-After` up to 900s). */
export function computeBackoffMs(streak: number, retryAfterHeader?: string | null): number {
  const expMs = Math.min(300_000, 30_000 * 2 ** Math.max(0, streak - 1));
  const raw = retryAfterHeader?.trim();
  if (!raw) return expMs;

  let headerMs = 0;
  if (/^\d+(\.\d+)?$/.test(raw)) {
    headerMs = Math.round(Number(raw) * 1000);
  } else {
    const until = Date.parse(raw);
    if (!Number.isNaN(until)) headerMs = until - Date.now();
  }
  if (headerMs > 0) return Math.min(900_000, Math.max(expMs, headerMs));
  return expMs;
}

/** Subtracts an overlap safety window from an ISO watermark so clock skew never skips updates. */
export function computeWatermarkQueryFloor(watermarkIso: string, overlapMs: number): string {
  const ms = Date.parse(watermarkIso);
  if (Number.isNaN(ms)) return watermarkIso;
  return new Date(Math.max(0, ms - overlapMs)).toISOString();
}

const ACTIVE_ONLINE_STATUSES = ['PENDING', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY'] as const;

export function buildActiveOnlineOrdersQuery(): Record<string, unknown> {
  return {
    from: [{ collectionId: 'onlineOrders' }],
    where: {
      fieldFilter: {
        field: { fieldPath: 'status' },
        op: 'IN',
        value: {
          arrayValue: {
            values: ACTIVE_ONLINE_STATUSES.map((status) => ({ stringValue: status })),
          },
        },
      },
    },
  };
}

export function buildIncrementalQuery(collectionId: string, fieldPath: string, sinceIso: string): Record<string, unknown> {
  return {
    from: [{ collectionId }],
    where: {
      fieldFilter: {
        field: { fieldPath },
        op: 'GREATER_THAN_OR_EQUAL',
        value: { stringValue: sinceIso },
      },
    },
  };
}

/** Safely parses a serialized JSON string or array into closed-shift record objects with non-empty string IDs. */
export function parseClosedShiftReportsRaw(raw: unknown): Array<Record<string, any>> {
  if (!raw) return [];
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (item): item is Record<string, any> =>
      Boolean(item) && typeof item === 'object' && typeof (item as any).id === 'string' && (item as any).id.trim().length > 0,
  );
}

function shiftRecordRichness(record: Record<string, any>): number {
  let score = 0;
  for (const value of Object.values(record)) {
    if (value !== undefined && value !== null) score += 1;
  }
  if (Array.isArray(record.categorySales) && record.categorySales.length > 0) score += 5;
  if (record.denominations && typeof record.denominations === 'object' && Object.keys(record.denominations).length > 0) {
    score += 3;
  }
  if (typeof record.note === 'string' && record.note.trim().length > 0) score += 2;
  if (typeof record.openedBy === 'string' && record.openedBy.trim().length > 0) score += 1;
  if (record.netProfit !== undefined && record.netProfit !== null) score += 1;
  if (record.uniqueCustomerCount !== undefined && record.uniqueCustomerCount !== null) score += 1;
  return score;
}

/** Safely parses a serialized JSON string or array into unique non-empty tombstoned shift IDs. */
export function parseDeletedClosedShiftIds(raw: unknown): string[] {
  if (!raw) return [];
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  const seen = new Set<string>();
  for (const item of parsed) {
    if (typeof item === 'string') {
      const clean = item.trim();
      if (clean) seen.add(clean);
    }
  }
  return [...seen].sort();
}

/** Union-merges local and remote deleted closed-shift tombstone IDs so deleted shifts never resurrect. */
export function mergeDeletedClosedShiftIds(localRaw: unknown, remoteRaw: unknown): string[] {
  const merged = new Set<string>([
    ...parseDeletedClosedShiftIds(localRaw),
    ...parseDeletedClosedShiftIds(remoteRaw),
  ]);
  return [...merged].sort();
}

function shiftRecordUpdatedMs(record: Record<string, any>): number {
  const ms = Date.parse(String(record.updatedAt || ''));
  return Number.isFinite(ms) ? ms : Number.NaN;
}

/**
 * Union-merges local and remote closed-shift archives by `id` without clobbering offline
 * or multi-terminal closes. On matching IDs, a strictly newer `updatedAt` (explicit Owner edit)
 * always wins over older copies; otherwise the richest snapshot is kept. Tombstoned IDs are excluded.
 */
export function mergeClosedShiftReports<T extends { id: string; closedAt?: string; updatedAt?: string }>(
  localRaw: unknown,
  remoteRaw: unknown,
  deletedIdsRaw?: unknown,
): T[] {
  const deleted = new Set(parseDeletedClosedShiftIds(deletedIdsRaw));
  const byId = new Map<string, Record<string, any>>();

  const upsert = (rec: Record<string, any>, preferIncomingOnTie: boolean) => {
    if (deleted.has(rec.id)) return;
    const existing = byId.get(rec.id);
    if (!existing) {
      byId.set(rec.id, rec);
      return;
    }
    const existingUpdated = shiftRecordUpdatedMs(existing);
    const incomingUpdated = shiftRecordUpdatedMs(rec);
    if (Number.isFinite(incomingUpdated) && Number.isFinite(existingUpdated) && incomingUpdated !== existingUpdated) {
      if (incomingUpdated > existingUpdated) byId.set(rec.id, rec);
      return;
    }
    if (Number.isFinite(incomingUpdated) && !Number.isFinite(existingUpdated)) {
      byId.set(rec.id, rec);
      return;
    }
    if (!Number.isFinite(incomingUpdated) && Number.isFinite(existingUpdated)) {
      return;
    }
    const existingRich = shiftRecordRichness(existing);
    const incomingRich = shiftRecordRichness(rec);
    if (incomingRich > existingRich || (preferIncomingOnTie && incomingRich === existingRich)) {
      byId.set(rec.id, rec);
    }
  };

  for (const rec of parseClosedShiftReportsRaw(localRaw)) {
    upsert(rec, true);
  }
  for (const rec of parseClosedShiftReportsRaw(remoteRaw)) {
    upsert(rec, true);
  }

  return [...byId.values()].sort((a, b) => {
    const aMs = Date.parse(String(a.closedAt || ''));
    const bMs = Date.parse(String(b.closedAt || ''));
    const aValid = Number.isFinite(aMs);
    const bValid = Number.isFinite(bMs);
    if (aValid && bValid && bMs !== aMs) return bMs - aMs;
    if (bValid && !aValid) return 1;
    if (aValid && !bValid) return -1;
    return String(b.id).localeCompare(String(a.id));
  }) as T[];
}
