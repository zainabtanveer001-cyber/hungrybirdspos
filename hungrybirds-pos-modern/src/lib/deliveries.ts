import { db } from './db';
import { logAudit } from './audit';
import { STATUS_LABEL, setOrderStatus } from './onlineOrders';
import { isActiveSale } from './orderSearch';
import { pushOrder } from './sync';
import type { Delivery, OnlineOrder, OnlineOrderStatus, Sale } from './db/types';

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
  opts: { rider?: string; eta?: string; username: string },
): Promise<{ orderTotal: number | null; onlineOrderUpdated: boolean }> {
  const { onlineOrder, orderTotal, onlineOrderCloudId, targetSaleId, backfill } =
    await resolveDeliveryContext(delivery);

  const riderName = opts.rider?.trim() || undefined;
  const etaText = opts.eta?.trim() || null;
  const nowIso = new Date().toISOString();

  await db.transaction('rw', db.deliveries, db.sales, async () => {
    await db.deliveries.update(delivery.id!, {
      status: 'ACTIVE',
      assignedTo: riderName,
      riderName,
      eta: etaText,
      pickedAt: nowIso,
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
export async function cancelDelivery(delivery: Delivery): Promise<void> {
  const sales = await db.sales.toArray();
  const sale = findLinkedSale(delivery, sales);
  const targetSaleId = sale?.id ?? delivery.saleId;

  await db.transaction('rw', db.deliveries, db.sales, async () => {
    if (targetSaleId !== undefined) {
      await db.sales.update(targetSaleId, { deliveryStatus: 'CANCELLED' });
    }
    await db.deliveries.delete(delivery.id!);
  });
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
