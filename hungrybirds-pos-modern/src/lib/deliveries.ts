import { db } from './db';
import { logAudit } from './audit';
import { formatWeightShort } from './cart';
import { formatAmount } from './format';
import { STATUS_LABEL, setOrderStatus } from './onlineOrders';
import { getSaleOrderNumber, isActiveSale } from './orderSearch';
import { allocateSaleRefundsByMethod } from './shift';
import { pushOrder } from './sync';
import type { CartItem, Delivery, DeliveryStatus, OnlineOrder, OnlineOrderStatus, Sale, UserRole } from './db/types';

export const DELIVERY_ETA_PRESETS = ['15 mins', '25 mins', '35 mins', '45 mins'] as const;
export const PENDING_DELAY_MINUTES = 20;
export const OVERDUE_DELAY_MINUTES = 45;

export type DeliveryStatusTab = 'ALL' | DeliveryStatus;
export type DeliveryTimeFilter = 'all' | 'shift' | 'today';

export interface DeliveryPaymentInfo {
  modeLabel: string;
  paymentSummary: string;
  isPrepaid: boolean;
  hasCod: boolean;
  codAmount: number;
  codCollected: boolean;
  codPending: boolean;
}

export interface DeliveryTimingInfo {
  elapsedMinutes: number;
  elapsedLabel: string;
  urgency: 'ok' | 'amber' | 'red';
  etaExceeded: boolean;
  orderedAtLabel: string;
  dispatchedAtLabel?: string;
  completedAtLabel?: string;
}

export interface DeliveryItemPreview {
  totalItems: number;
  previewLabels: string[];
  remainingCount: number;
  items: CartItem[];
}

export interface EnrichedDeliveryRow {
  delivery: Delivery;
  sale?: Sale;
  onlineOrder?: OnlineOrder;
  orderTotal: number | null;
  orderCode: string;
  isWebsiteOrder: boolean;
  payment: DeliveryPaymentInfo;
  timing: DeliveryTimingInfo;
  itemPreview: DeliveryItemPreview;
  searchText?: string;
  phoneDigits?: string;
}

export interface DeliverySummaryStats {
  pendingCount: number;
  activeCount: number;
  completedCount: number;
  delayedCount: number;
  codPendingCount: number;
  codPendingAmount: number;
  totalSales: number;
  totalDeliveryCharges: number;
}

function roundTwo(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100) / 100;
}

function formatDurationLabel(minutes: number): string {
  const clean = Math.max(0, Math.floor(minutes));
  if (clean < 1) return '< 1m';
  if (clean < 60) return `${clean}m`;
  const hours = Math.floor(clean / 60);
  const rem = clean % 60;
  return rem > 0 ? `${hours}h ${rem}m` : `${hours}h`;
}

const TIME_FORMATTER = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });

function formatClockLabel(iso?: string): string | undefined {
  if (!iso) return undefined;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return undefined;
  return TIME_FORMATTER.format(new Date(ms));
}

function buildDeliverySearchFields(
  delivery: Delivery,
  orderCode: string,
  items: readonly CartItem[],
): { searchText: string; phoneDigits: string } {
  return {
    phoneDigits: (delivery.customerPhone || '').replace(/\D/g, ''),
    searchText: [
      orderCode,
      delivery.saleId !== undefined ? `#${delivery.saleId}` : '',
      delivery.id !== undefined ? String(delivery.id) : '',
      delivery.customerName || '',
      delivery.customerPhone || '',
      delivery.customerAddress || '',
      delivery.deliveryNote || '',
      delivery.assignedTo || delivery.riderName || '',
      ...items.map((item) => item.name),
    ]
      .join(' ')
      .toLowerCase(),
  };
}

/** Only the Owner may delete completed delivery archive entries. */
export function canDeleteDelivery(role?: UserRole | string): boolean {
  return role === 'OWNER';
}

/** Extracts the first positive minute estimate from strings like `"25 mins"`, `"30m"`, or `"45"`. */
export function parseEtaMinutes(eta?: string | null): number | null {
  if (!eta) return null;
  const match = /(\d+(?:\.\d+)?)/.exec(String(eta));
  if (!match) return null;
  const val = Math.round(Number(match[1]));
  if (!Number.isFinite(val) || val <= 0 || val > 600) return null;
  return val;
}

/** Resolves payment mode, prepaid status, and net Cash-on-Delivery (COD) amount for a delivery order. */
export function resolveDeliveryPaymentInfo(
  delivery: Delivery,
  sale?: Sale,
  onlineOrder?: OnlineOrder,
): DeliveryPaymentInfo {
  const codCollected = Boolean(delivery.codCollected);
  const orderTotal = resolveDeliveryOrderTotal(delivery, sale, onlineOrder);
  const payments = sale?.payments ?? [];

  if (payments.length === 0) {
    if (orderTotal !== null && orderTotal > 0) {
      const codAmount = roundTwo(orderTotal);
      return {
        modeLabel: 'Cash',
        paymentSummary: 'Cash',
        isPrepaid: false,
        hasCod: true,
        codAmount,
        codCollected,
        codPending: !codCollected,
      };
    }
    return {
      modeLabel: 'Unknown',
      paymentSummary: 'Payment not recorded',
      isPrepaid: false,
      hasCod: false,
      codAmount: 0,
      codCollected,
      codPending: false,
    };
  }

  let cashTotal = 0;
  let cardTotal = 0;
  let onlineTotal = 0;
  for (const p of payments) {
    const amt = Math.max(0, Number(p.amount) || 0);
    if (p.method === 'Card') cardTotal = roundTwo(cardTotal + amt);
    else if (p.method === 'Online') onlineTotal = roundTwo(onlineTotal + amt);
    else cashTotal = roundTwo(cashTotal + amt);
  }

  const refunds = sale ? allocateSaleRefundsByMethod(sale) : { cashRefunded: 0, cardRefunded: 0, onlineRefunded: 0 };
  const netCash = roundTwo(Math.max(0, cashTotal - refunds.cashRefunded));
  const activeMethods: string[] = [];
  if (cashTotal > 0) activeMethods.push('Cash');
  if (cardTotal > 0) activeMethods.push('Card');
  if (onlineTotal > 0) activeMethods.push('Online');

  const modeLabel = activeMethods.length > 1 ? 'Split' : activeMethods[0] ?? 'Unknown';
  const parts: string[] = [];
  if (cashTotal > 0) parts.push(`Cash ${formatAmount(netCash)}`);
  if (cardTotal > 0) parts.push(`Card ${formatAmount(roundTwo(Math.max(0, cardTotal - refunds.cardRefunded)))}`);
  if (onlineTotal > 0) parts.push(`Online ${formatAmount(roundTwo(Math.max(0, onlineTotal - refunds.onlineRefunded)))}`);
  const paymentSummary = activeMethods.length === 1 ? activeMethods[0] : parts.join(' + ') || 'Payment not recorded';

  const hasCod = netCash > 0;
  const isPrepaid = activeMethods.length > 0 && !hasCod;

  return {
    modeLabel,
    paymentSummary,
    isPrepaid,
    hasCod,
    codAmount: netCash,
    codCollected,
    codPending: hasCod && !codCollected,
  };
}

/** Computes live elapsed minutes, overdue urgency, and formatted timeline timestamps for a delivery. */
export function computeDeliveryTiming(delivery: Delivery, nowMs: number = Date.now()): DeliveryTimingInfo {
  const startMs = Date.parse(delivery.createdAt);
  const pickedMs = delivery.pickedAt ? Date.parse(delivery.pickedAt) : Number.NaN;
  const completedMs = delivery.completedAt ? Date.parse(delivery.completedAt) : Number.NaN;

  const endMs =
    delivery.status === 'COMPLETED' && Number.isFinite(completedMs) ? completedMs : nowMs;
  const elapsedMinutes = Number.isFinite(startMs)
    ? Math.max(0, Math.floor((endMs - startMs) / 60_000))
    : 0;
  const elapsedLabel = formatDurationLabel(elapsedMinutes);

  let urgency: 'ok' | 'amber' | 'red' = 'ok';
  let etaExceeded = false;

  if (delivery.status === 'PENDING') {
    if (elapsedMinutes > OVERDUE_DELAY_MINUTES) urgency = 'red';
    else if (elapsedMinutes > PENDING_DELAY_MINUTES) urgency = 'amber';
  } else if (delivery.status === 'ACTIVE') {
    const etaMinutes = parseEtaMinutes(delivery.eta);
    const sinceDispatchMinutes = Number.isFinite(pickedMs)
      ? Math.max(0, Math.floor((nowMs - pickedMs) / 60_000))
      : elapsedMinutes;
    etaExceeded = etaMinutes !== null && sinceDispatchMinutes > etaMinutes;
    if (elapsedMinutes > OVERDUE_DELAY_MINUTES || etaExceeded) urgency = 'red';
    else if (elapsedMinutes > PENDING_DELAY_MINUTES) urgency = 'amber';
  }

  return {
    elapsedMinutes,
    elapsedLabel,
    urgency,
    etaExceeded,
    orderedAtLabel: formatClockLabel(delivery.createdAt) ?? '—',
    dispatchedAtLabel: formatClockLabel(delivery.pickedAt),
    completedAtLabel: formatClockLabel(delivery.completedAt),
  };
}

/** Builds a clean top-3 items preview plus the full items array for expandable delivery details. */
export function buildDeliveryItemPreview(sale?: Sale, onlineOrder?: OnlineOrder): DeliveryItemPreview {
  const items = sale?.items?.length ? sale.items : onlineOrder?.items ?? [];
  const previewLabels = items.slice(0, 3).map((item) => {
    if (item.weightKg && item.weightKg > 0) {
      return `${formatWeightShort(item.weightKg)} ${item.name}`;
    }
    return `${item.qty}× ${item.name}`;
  });
  return {
    totalItems: items.length,
    previewLabels,
    remainingCount: Math.max(0, items.length - 3),
    items,
  };
}

/** Builds a Google Maps search URL for a customer delivery address. */
export function buildGoogleMapsSearchUrl(address?: string): string | null {
  const clean = (address || '').trim();
  if (!clean) return null;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(clean)}`;
}

/** Builds a `tel:` link if the phone string contains at least 7 digits. */
export function buildTelHref(phone?: string): string | null {
  const trimmed = (phone || '').trim();
  if (!trimmed) return null;
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 7) return null;
  return `tel:${hasPlus ? '+' : ''}${digits}`;
}

/** Returns up to 15 unique recent rider names ordered newest-first for quick dispatch autocomplete. */
export function extractRecentRiders(deliveries: readonly Delivery[]): string[] {
  const sorted = [...deliveries].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  const seen = new Set<string>();
  const riders: string[] = [];
  for (const d of sorted) {
    const name = (d.assignedTo || d.riderName || '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    riders.push(name);
    if (riders.length >= 15) break;
  }
  return riders;
}

/** Filters enriched delivery rows by search query, status tab, and time window (sorted newest-first). */
export function filterDeliveries(
  rows: readonly EnrichedDeliveryRow[],
  opts: {
    query?: string;
    statusTab?: DeliveryStatusTab;
    timeFilter?: DeliveryTimeFilter;
    shiftStartIso?: string;
    nowMs?: number;
  } = {},
): EnrichedDeliveryRow[] {
  const q = (opts.query || '').trim().toLowerCase();
  const qDigits = q.replace(/\D/g, '');
  const statusTab = opts.statusTab ?? 'ALL';
  const timeFilter = opts.timeFilter ?? 'all';
  const nowDate = new Date(opts.nowMs ?? Date.now());

  let floorMs = Number.NaN;
  if (timeFilter === 'today') {
    floorMs = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
  } else if (timeFilter === 'shift' && opts.shiftStartIso) {
    const parsed = Date.parse(opts.shiftStartIso);
    if (Number.isFinite(parsed)) floorMs = parsed;
  }

  return rows
    .filter((row) => {
      if (statusTab !== 'ALL' && row.delivery.status !== statusTab) return false;
      if (Number.isFinite(floorMs)) {
        const createdMs = Date.parse(row.delivery.createdAt);
        if (!Number.isFinite(createdMs) || createdMs < floorMs) return false;
      }
      if (!q) return true;
      const phoneDigits = row.phoneDigits ?? (row.delivery.customerPhone || '').replace(/\D/g, '');
      const haystack =
        row.searchText ?? buildDeliverySearchFields(row.delivery, row.orderCode, row.itemPreview.items).searchText;
      if (haystack.includes(q)) return true;
      return qDigits.length >= 3 && phoneDigits.includes(qDigits);
    })
    .sort((a, b) => (b.delivery.createdAt || '').localeCompare(a.delivery.createdAt || ''));
}

/** Computes top KPI summary metrics across a set of enriched delivery rows. */
export function summarizeDeliveries(rows: readonly EnrichedDeliveryRow[]): DeliverySummaryStats {
  let pendingCount = 0;
  let activeCount = 0;
  let completedCount = 0;
  let delayedCount = 0;
  let codPendingCount = 0;
  let codPendingAmount = 0;
  let totalSales = 0;
  let totalDeliveryCharges = 0;

  for (const row of rows) {
    const st = row.delivery.status;
    if (st === 'PENDING') pendingCount += 1;
    else if (st === 'ACTIVE') activeCount += 1;
    else if (st === 'COMPLETED') completedCount += 1;

    if (row.timing.urgency === 'amber' || row.timing.urgency === 'red') {
      delayedCount += 1;
    }
    if (row.payment.codPending) {
      codPendingCount += 1;
      codPendingAmount = roundTwo(codPendingAmount + row.payment.codAmount);
    }
    if (row.orderTotal !== null && Number.isFinite(row.orderTotal)) {
      totalSales = roundTwo(totalSales + row.orderTotal);
    }
    totalDeliveryCharges = roundTwo(totalDeliveryCharges + (Number(row.delivery.deliveryCharge) || 0));
  }

  return {
    pendingCount,
    activeCount,
    completedCount,
    delayedCount,
    codPendingCount,
    codPendingAmount,
    totalSales,
    totalDeliveryCharges,
  };
}

/**
 * Enriches raw Delivery rows with linked sale, website order, payment, timing, item preview,
 * and precomputed search text using single-pass O(D + S + O) hash indices.
 */
export function enrichDeliveries(
  deliveries: readonly Delivery[],
  sales: readonly Sale[],
  onlineOrders: readonly OnlineOrder[],
  nowMs: number = Date.now(),
): EnrichedDeliveryRow[] {
  const activeSales = sales.filter(isActiveSale);
  const pool = activeSales.length > 0 ? activeSales : sales;

  const saleByCloudOrder = new Map<string, Sale>();
  const saleByIdAndStamp = new Map<string, Sale>();
  const deliverySaleById = new Map<number, Sale>();
  const saleById = new Map<number, Sale>();
  const deliverySalesByLocalId = new Map<number, Sale[]>();

  for (const s of pool) {
    if (s.onlineOrderId && !saleByCloudOrder.has(s.onlineOrderId)) {
      saleByCloudOrder.set(s.onlineOrderId, s);
    }
    if (s.timestamp) {
      if (s.id !== undefined) {
        const key = `${s.id}|${s.timestamp}`;
        if (!saleByIdAndStamp.has(key)) saleByIdAndStamp.set(key, s);
      }
      if (s.localId !== undefined) {
        const key = `${s.localId}|${s.timestamp}`;
        if (!saleByIdAndStamp.has(key)) saleByIdAndStamp.set(key, s);
      }
    }
    if (s.id !== undefined) {
      if (!saleById.has(s.id)) saleById.set(s.id, s);
      if (s.orderType === 'DELIVERY' && !deliverySaleById.has(s.id)) {
        deliverySaleById.set(s.id, s);
      }
    }
    if (s.localId !== undefined && s.orderType === 'DELIVERY') {
      const list = deliverySalesByLocalId.get(s.localId);
      if (list) list.push(s);
      else deliverySalesByLocalId.set(s.localId, [s]);
    }
  }

  const onlineByCloudId = new Map<string, OnlineOrder>();
  const onlineByLocalId = new Map<number, OnlineOrder>();
  const onlineBySaleId = new Map<number, OnlineOrder[]>();

  for (const o of onlineOrders) {
    if (o.cloudId && !onlineByCloudId.has(o.cloudId)) onlineByCloudId.set(o.cloudId, o);
    if (o.id !== undefined && !onlineByLocalId.has(o.id)) onlineByLocalId.set(o.id, o);
    if (o.saleId !== undefined) {
      const list = onlineBySaleId.get(o.saleId);
      if (list) list.push(o);
      else onlineBySaleId.set(o.saleId, [o]);
    }
  }

  const resolveSale = (delivery: Delivery): Sale | undefined => {
    if (delivery.onlineOrderCloudId) {
      const byCloudOrder = saleByCloudOrder.get(delivery.onlineOrderCloudId);
      if (byCloudOrder) return byCloudOrder;
    }
    if (delivery.saleId === undefined) return undefined;

    if (delivery.createdAt) {
      const byStamp = saleByIdAndStamp.get(`${delivery.saleId}|${delivery.createdAt}`);
      if (byStamp) return byStamp;
    }

    const byDeliveryId = deliverySaleById.get(delivery.saleId);
    if (byDeliveryId) return byDeliveryId;

    const byId = saleById.get(delivery.saleId);
    if (byId) return byId;

    const candidates = deliverySalesByLocalId.get(delivery.saleId);
    if (!candidates) return undefined;
    return candidates.find(
      (s) =>
        !delivery.customerPhone ||
        s.deliveryInfo?.phone === delivery.customerPhone ||
        s.customer?.phone === delivery.customerPhone,
    );
  };

  const resolveOnlineOrder = (delivery: Delivery, sale?: Sale): OnlineOrder | undefined => {
    const cloudId = delivery.onlineOrderCloudId || sale?.onlineOrderId || undefined;
    if (cloudId) {
      const byCloud = onlineByCloudId.get(cloudId);
      if (byCloud) return byCloud;
    }
    if (delivery.onlineOrderId !== undefined) {
      const byLocalId = onlineByLocalId.get(delivery.onlineOrderId);
      if (byLocalId) return byLocalId;
    }
    if (delivery.saleId !== undefined) {
      const bySale = onlineBySaleId.get(delivery.saleId);
      if (bySale && bySale.length > 0) {
        const bySaleAndPhone = bySale.find(
          (o) => !delivery.customerPhone || o.customer?.phone === delivery.customerPhone,
        );
        return bySaleAndPhone ?? bySale[0];
      }
    }
    if (sale?.localId !== undefined) {
      const byLocalSale = onlineBySaleId.get(sale.localId);
      if (byLocalSale && byLocalSale.length > 0) return byLocalSale[0];
    }
    return undefined;
  };

  return deliveries.map((delivery) => {
    const sale = resolveSale(delivery);
    const onlineOrder = resolveOnlineOrder(delivery, sale);
    const orderTotal = resolveDeliveryOrderTotal(delivery, sale, onlineOrder);
    const orderCode =
      (sale ? getSaleOrderNumber(sale) : '') ||
      (delivery.saleId !== undefined ? `HBR-${delivery.saleId}` : delivery.id !== undefined ? `DEL-${delivery.id}` : 'DEL');
    const isWebsiteOrder = Boolean(onlineOrder || delivery.onlineOrderCloudId || sale?.onlineOrderId);
    const itemPreview = buildDeliveryItemPreview(sale, onlineOrder);
    const { searchText, phoneDigits } = buildDeliverySearchFields(delivery, orderCode, itemPreview.items);
    return {
      delivery,
      sale,
      onlineOrder,
      orderTotal,
      orderCode,
      isWebsiteOrder,
      payment: resolveDeliveryPaymentInfo(delivery, sale, onlineOrder),
      timing: computeDeliveryTiming(delivery, nowMs),
      itemPreview,
      searchText,
      phoneDigits,
    };
  });
}

/** Updates elapsed timers only for open (`PENDING`/`ACTIVE`) deliveries; keeps `COMPLETED` references unchanged. */
export function refreshDeliveryTimings(
  rows: readonly EnrichedDeliveryRow[],
  nowMs: number,
): EnrichedDeliveryRow[] {
  return rows.map((row) =>
    row.delivery.status === 'COMPLETED'
      ? row
      : { ...row, timing: computeDeliveryTiming(row.delivery, nowMs) },
  );
}

/**
 * Resolves the local or synced Sale backing a delivery record.
 * Falls back across `onlineOrderId`, timestamp+id, same-device `id`, and cross-device `localId`+phone.
 */
export function findLinkedSale(delivery: Delivery, sales: readonly Sale[]): Sale | undefined {
  const activeSales = sales.filter(isActiveSale);
  const pool = activeSales.length > 0 ? activeSales : sales;
  if (delivery.onlineOrderCloudId) {
    const byCloudOrder = pool.find((s) => s.onlineOrderId === delivery.onlineOrderCloudId);
    if (byCloudOrder) return byCloudOrder;
  }

  if (delivery.saleId === undefined) return undefined;

  const byStamp = pool.find(
    (s) => (s.id === delivery.saleId || s.localId === delivery.saleId) && s.timestamp === delivery.createdAt,
  );
  if (byStamp) return byStamp;

  const byDeliveryId = pool.find((s) => s.id === delivery.saleId && s.orderType === 'DELIVERY');
  if (byDeliveryId) return byDeliveryId;

  const byId = pool.find((s) => s.id === delivery.saleId);
  if (byId) return byId;

  return pool.find(
    (s) =>
      s.localId === delivery.saleId &&
      s.orderType === 'DELIVERY' &&
      (!delivery.customerPhone ||
        s.deliveryInfo?.phone === delivery.customerPhone ||
        s.customer?.phone === delivery.customerPhone),
  );
}

/**
 * Resolves the website OnlineOrder linked to a delivery via cloud ID, local online order ID,
 * sale ID, or cross-device `sale.localId`.
 */
export function findLinkedOnlineOrder(
  delivery: Delivery,
  onlineOrders: readonly OnlineOrder[],
  sale?: Sale,
): OnlineOrder | undefined {
  const cloudId = delivery.onlineOrderCloudId || sale?.onlineOrderId || undefined;
  if (cloudId) {
    const byCloud = onlineOrders.find((o) => o.cloudId && o.cloudId === cloudId);
    if (byCloud) return byCloud;
  }

  if (delivery.onlineOrderId !== undefined) {
    const byLocalId = onlineOrders.find((o) => o.id !== undefined && o.id === delivery.onlineOrderId);
    if (byLocalId) return byLocalId;
  }

  if (delivery.saleId !== undefined) {
    const bySaleAndPhone = onlineOrders.find(
      (o) =>
        o.saleId === delivery.saleId &&
        (!delivery.customerPhone || o.customer?.phone === delivery.customerPhone),
    );
    if (bySaleAndPhone) return bySaleAndPhone;

    const bySaleId = onlineOrders.find((o) => o.saleId === delivery.saleId);
    if (bySaleId) return bySaleId;
  }

  if (sale?.localId !== undefined) {
    return onlineOrders.find((o) => o.saleId === sale.localId);
  }

  return undefined;
}

/** Resolves the order total in priority order: stored `delivery.orderTotal`, linked `sale.total`, or `onlineOrder.total`. */
export function resolveDeliveryOrderTotal(
  delivery: Delivery,
  sale?: Sale,
  onlineOrder?: OnlineOrder,
): number | null {
  if (typeof delivery.orderTotal === 'number' && Number.isFinite(delivery.orderTotal)) {
    return delivery.orderTotal;
  }
  if (typeof sale?.total === 'number' && Number.isFinite(sale.total)) {
    return sale.total;
  }
  if (typeof onlineOrder?.total === 'number' && Number.isFinite(onlineOrder.total)) {
    return onlineOrder.total;
  }
  return null;
}

async function resolveDeliveryContext(delivery: Delivery) {
  const [sales, onlineOrders] = await Promise.all([db.sales.toArray(), db.onlineOrders.toArray()]);
  const sale = findLinkedSale(delivery, sales);
  const onlineOrder = findLinkedOnlineOrder(delivery, onlineOrders, sale);
  const orderTotal = resolveDeliveryOrderTotal(delivery, sale, onlineOrder);
  const onlineOrderCloudId = delivery.onlineOrderCloudId || sale?.onlineOrderId || onlineOrder?.cloudId || null;
  const onlineOrderId = delivery.onlineOrderId ?? onlineOrder?.id;
  const targetSaleId = sale?.id ?? delivery.saleId;

  const backfill: Partial<Delivery> = {
    ...(orderTotal !== null && delivery.orderTotal == null ? { orderTotal } : {}),
    ...(onlineOrderId !== undefined && delivery.onlineOrderId == null ? { onlineOrderId } : {}),
    ...(onlineOrderCloudId && !delivery.onlineOrderCloudId ? { onlineOrderCloudId } : {}),
  };

  return { sale, onlineOrder, orderTotal, onlineOrderCloudId, targetSaleId, backfill };
}

async function propagateOnlineOrderStatus(params: {
  delivery: Delivery;
  onlineOrder?: OnlineOrder;
  onlineOrderCloudId: string | null;
  orderTotal: number | null;
  status: 'OUT_FOR_DELIVERY' | 'COMPLETED';
  nowIso: string;
  username: string;
  riderName?: string;
  eta?: string | null;
}): Promise<boolean> {
  const { delivery, onlineOrder, onlineOrderCloudId, orderTotal, status, nowIso, username, riderName, eta } = params;

  if (onlineOrder?.id !== undefined) {
    if (onlineOrder.status === 'COMPLETED' || onlineOrder.status === 'REJECTED') return false;
    await setOrderStatus(onlineOrder.id, status, username, {
      ...(riderName ? { riderName } : {}),
      ...(eta ? { eta } : {}),
    });
    return true;
  }

  if (onlineOrderCloudId) {
    pushOrder({
      cloudId: onlineOrderCloudId,
      createdAt: delivery.createdAt,
      customer: {
        name: delivery.customerName,
        phone: delivery.customerPhone,
        address: delivery.customerAddress,
      },
      orderType: 'DELIVERY',
      items: [],
      total: orderTotal ?? 0,
      status,
      ...(status === 'OUT_FOR_DELIVERY' ? { dispatchedAt: nowIso } : { completedAt: nowIso }),
      saleId: delivery.saleId,
      ...(riderName ? { riderName } : {}),
      ...(eta ? { eta } : {}),
    });
    await logAudit(
      `ONLINE_ORDER_${status}`,
      `Website order (${onlineOrderCloudId}) → ${STATUS_LABEL[status]}`,
      username,
      delivery.saleId,
    );
    return true;
  }

  return false;
}

/**
 * Assigns a rider/ETA, activates the delivery locally, backfills missing total/links,
 * and pushes `OUT_FOR_DELIVERY` to any linked customer website order.
 */
export async function startDelivery(
  delivery: Delivery,
  opts: { rider?: string; eta?: string; deliveryNote?: string; username: string },
): Promise<{ orderTotal: number | null; onlineOrderUpdated: boolean }> {
  const { onlineOrder, orderTotal, onlineOrderCloudId, targetSaleId, backfill } =
    await resolveDeliveryContext(delivery);

  const riderName = opts.rider?.trim() || undefined;
  const etaText = opts.eta?.trim() || null;
  const noteText = opts.deliveryNote !== undefined ? opts.deliveryNote.trim() || undefined : delivery.deliveryNote;
  const nowIso = new Date().toISOString();

  await db.transaction('rw', db.deliveries, db.sales, async () => {
    await db.deliveries.update(delivery.id!, {
      status: 'ACTIVE',
      assignedTo: riderName,
      riderName,
      eta: etaText,
      pickedAt: nowIso,
      ...(noteText ? { deliveryNote: noteText } : {}),
      ...backfill,
    });
    if (targetSaleId !== undefined) {
      await db.sales.update(targetSaleId, { deliveryStatus: 'ACTIVE' });
    }
  });

  const onlineOrderUpdated = await propagateOnlineOrderStatus({
    delivery,
    onlineOrder,
    onlineOrderCloudId,
    orderTotal,
    status: 'OUT_FOR_DELIVERY',
    nowIso,
    username: opts.username,
    riderName,
    eta: etaText,
  });

  return { orderTotal, onlineOrderUpdated };
}

/**
 * Marks an active delivery as completed locally and pushes `COMPLETED` to any linked
 * customer website order.
 */
export async function completeDelivery(
  delivery: Delivery,
  username: string,
): Promise<{ orderTotal: number | null; onlineOrderUpdated: boolean }> {
  const { onlineOrder, orderTotal, onlineOrderCloudId, targetSaleId, backfill } =
    await resolveDeliveryContext(delivery);

  const nowIso = new Date().toISOString();

  await db.transaction('rw', db.deliveries, db.sales, async () => {
    await db.deliveries.update(delivery.id!, {
      status: 'COMPLETED',
      completedAt: nowIso,
      ...backfill,
    });
    if (targetSaleId !== undefined) {
      await db.sales.update(targetSaleId, { deliveryStatus: 'DELIVERED' });
    }
  });

  const onlineOrderUpdated = await propagateOnlineOrderStatus({
    delivery,
    onlineOrder,
    onlineOrderCloudId,
    orderTotal,
    status: 'COMPLETED',
    nowIso,
    username,
  });

  return { orderTotal, onlineOrderUpdated };
}

/** Cancels a pending delivery record and marks its linked sale `CANCELLED`. */
export async function cancelDelivery(delivery: Delivery, username = 'Staff'): Promise<void> {
  const sales = await db.sales.toArray();
  const sale = findLinkedSale(delivery, sales);
  const targetSaleId = sale?.id ?? delivery.saleId;

  await db.transaction('rw', db.deliveries, db.sales, async () => {
    if (targetSaleId !== undefined) {
      await db.sales.update(targetSaleId, { deliveryStatus: 'CANCELLED' });
    }
    await db.deliveries.delete(delivery.id!);
  });

  await logAudit(
    'DELIVERY_CANCELLED',
    `Cancelled delivery #${delivery.id ?? ''}${delivery.customerName ? ` (${delivery.customerName})` : ''}`,
    username,
    delivery.saleId,
  );
}

/** Updates rider, ETA, address, or delivery note on a Pending/Active delivery and syncs active website orders. */
export async function updateDeliveryDetails(
  delivery: Delivery,
  patch: {
    riderName?: string;
    eta?: string;
    customerAddress?: string;
    deliveryNote?: string;
    username: string;
  },
): Promise<{ onlineOrderUpdated: boolean }> {
  const { onlineOrder, orderTotal, onlineOrderCloudId } = await resolveDeliveryContext(delivery);
  const nextAddress =
    patch.customerAddress !== undefined ? patch.customerAddress.trim() : delivery.customerAddress;
  if (patch.customerAddress !== undefined && !nextAddress) {
    throw new Error('Delivery address cannot be empty.');
  }

  const riderName =
    patch.riderName !== undefined ? patch.riderName.trim() || undefined : delivery.assignedTo || delivery.riderName;
  const etaText = patch.eta !== undefined ? patch.eta.trim() || null : delivery.eta ?? null;
  const deliveryNote =
    patch.deliveryNote !== undefined ? patch.deliveryNote.trim() || undefined : delivery.deliveryNote;

  await db.deliveries.update(delivery.id!, {
    assignedTo: riderName,
    riderName,
    eta: etaText,
    customerAddress: nextAddress,
    deliveryNote,
  });

  let onlineOrderUpdated = false;
  if (delivery.status === 'ACTIVE') {
    onlineOrderUpdated = await propagateOnlineOrderStatus({
      delivery: { ...delivery, customerAddress: nextAddress },
      onlineOrder,
      onlineOrderCloudId,
      orderTotal,
      status: 'OUT_FOR_DELIVERY',
      nowIso: delivery.pickedAt || new Date().toISOString(),
      username: patch.username,
      riderName,
      eta: etaText,
    });
  }

  await logAudit(
    'DELIVERY_UPDATED',
    `Updated delivery #${delivery.id ?? ''}${riderName ? ` · Rider: ${riderName}` : ''}${etaText ? ` · ETA: ${etaText}` : ''}`,
    patch.username,
    delivery.saleId,
  );

  return { onlineOrderUpdated };
}

/** Toggles whether Cash-on-Delivery (COD) cash has been collected back from the rider/customer. */
export async function toggleDeliveryCodCollected(
  delivery: Delivery,
  collected: boolean,
  username: string,
): Promise<void> {
  const nowIso = new Date().toISOString();
  await db.deliveries.update(
    delivery.id!,
    collected
      ? { codCollected: true, codCollectedAt: nowIso, codCollectedBy: username }
      : { codCollected: false, codCollectedAt: undefined, codCollectedBy: undefined },
  );
  await logAudit(
    'DELIVERY_COD_COLLECTED',
    `Delivery #${delivery.id ?? ''} COD marked ${collected ? 'collected' : 'pending'}`,
    username,
    delivery.saleId,
  );
}

/** Owner-only deletion of a completed delivery row; never deletes linked orders or customers. */
export async function deleteCompletedDelivery(
  delivery: Delivery,
  username: string,
  role?: UserRole | string,
): Promise<void> {
  if (!canDeleteDelivery(role)) {
    throw new Error('Only the Owner can delete delivery records.');
  }
  await db.deliveries.delete(delivery.id!);
  await logAudit(
    'DELIVERY_DELETED',
    `Deleted completed delivery #${delivery.id ?? ''}${delivery.customerName ? ` (${delivery.customerName})` : ''}. Order & customer preserved.`,
    username,
    delivery.saleId,
  );
}

/**
 * Keeps the Deliveries board aligned when staff advance an online order directly inside
 * the Online Orders modal (`OUT_FOR_DELIVERY` -> `ACTIVE`, `COMPLETED` -> `COMPLETED`).
 */
export async function syncDeliveryFromOnlineOrder(
  order: OnlineOrder,
  nextStatus: OnlineOrderStatus,
): Promise<void> {
  if (nextStatus !== 'OUT_FOR_DELIVERY' && nextStatus !== 'COMPLETED') return;

  const [deliveries, sales] = await Promise.all([db.deliveries.toArray(), db.sales.toArray()]);
  const linkedSaleByCloudOrder = order.cloudId
    ? sales.find((s) => s.onlineOrderId === order.cloudId)
    : undefined;
  const delivery =
    (order.cloudId ? deliveries.find((d) => d.onlineOrderCloudId === order.cloudId) : undefined) ??
    (order.id !== undefined ? deliveries.find((d) => d.onlineOrderId === order.id) : undefined) ??
    (order.saleId !== undefined ? deliveries.find((d) => d.saleId === order.saleId) : undefined) ??
    (linkedSaleByCloudOrder?.id !== undefined
      ? deliveries.find((d) => d.saleId === linkedSaleByCloudOrder.id)
      : undefined);

  if (!delivery?.id) return;

  const sale = findLinkedSale(delivery, sales) ?? linkedSaleByCloudOrder;
  const targetSaleId = sale?.id ?? delivery.saleId ?? order.saleId;
  const nowIso = new Date().toISOString();

  if (nextStatus === 'OUT_FOR_DELIVERY' && delivery.status === 'PENDING') {
    await db.transaction('rw', db.deliveries, db.sales, async () => {
      await db.deliveries.update(delivery.id!, { status: 'ACTIVE', pickedAt: nowIso });
      if (targetSaleId !== undefined) {
        await db.sales.update(targetSaleId, { deliveryStatus: 'ACTIVE' });
      }
    });
  } else if (nextStatus === 'COMPLETED' && delivery.status !== 'COMPLETED') {
    await db.transaction('rw', db.deliveries, db.sales, async () => {
      await db.deliveries.update(delivery.id!, { status: 'COMPLETED', completedAt: nowIso });
      if (targetSaleId !== undefined) {
        await db.sales.update(targetSaleId, { deliveryStatus: 'DELIVERED' });
      }
    });
  }
}
