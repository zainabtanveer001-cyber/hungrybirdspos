import { useState } from 'react';
import { Phone, MapPin } from 'lucide-react';
import { db } from '../lib/db';
import { useLive } from '../lib/useLive';
import { formatAmount } from '../lib/format';
import { STATUS_LABEL } from '../lib/onlineOrders';
import {
  cancelDelivery,
  completeDelivery,
  findLinkedOnlineOrder,
  findLinkedSale,
  resolveDeliveryOrderTotal,
  startDelivery,
} from '../lib/deliveries';
import { Modal } from './Modal';
import type { Delivery, DeliveryStatus } from '../lib/db/types';

const COLUMNS: Array<{ status: DeliveryStatus; label: string }> = [
  { status: 'PENDING', label: 'Pending' },
  { status: 'ACTIVE', label: 'Active' },
  { status: 'COMPLETED', label: 'Completed' },
];

export function DeliveriesModal({
  username = 'Staff',
  onClose,
  notify,
}: {
  username?: string;
  onClose: () => void;
  notify: (message: string) => void;
}) {
  const deliveries = useLive(() => db.deliveries.toArray(), []) ?? [];
  const sales = useLive(() => db.sales.toArray(), []) ?? [];
  const onlineOrders = useLive(() => db.onlineOrders.toArray(), []) ?? [];
  const [rider, setRider] = useState<Record<number, string>>({});
  const [etas, setEtas] = useState<Record<number, string>>({});
  const [busyId, setBusyId] = useState<number | null>(null);

  async function start(delivery: Delivery) {
    const id = delivery.id!;
    setBusyId(id);
    try {
      const { onlineOrderUpdated } = await startDelivery(delivery, {
        rider: rider[id],
        eta: etas[id],
        username,
      });
      setRider((r) => {
        const next = { ...r };
        delete next[id];
        return next;
      });
      setEtas((e) => {
        const next = { ...e };
        delete next[id];
        return next;
      });
      notify(
        onlineOrderUpdated
          ? `Delivery #${id} started — customer website updated to Out for delivery.`
          : `Delivery #${id} started.`,
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : `Could not start delivery #${id}.`);
    } finally {
      setBusyId(null);
    }
  }

  async function complete(delivery: Delivery) {
    const id = delivery.id!;
    setBusyId(id);
    try {
      const { onlineOrderUpdated } = await completeDelivery(delivery, username);
      notify(
        onlineOrderUpdated
          ? `Delivery #${id} completed — customer website updated to Completed.`
          : `Delivery #${id} completed.`,
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : `Could not complete delivery #${id}.`);
    } finally {
      setBusyId(null);
    }
  }

  async function cancel(delivery: Delivery) {
    const id = delivery.id!;
    setBusyId(id);
    try {
      await cancelDelivery(delivery);
      notify(`Delivery #${id} cancelled.`);
    } catch (err) {
      notify(err instanceof Error ? err.message : `Could not cancel delivery #${id}.`);
    } finally {
      setBusyId(null);
    }
  }

  async function remove(delivery: Delivery) {
    const id = delivery.id!;
    setBusyId(id);
    try {
      await db.deliveries.delete(id);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Modal title="Delivery Management" onClose={onClose} wide>
      <div className="space-y-6">
        {COLUMNS.map(({ status, label }) => {
          const rows = deliveries
            .filter((d) => d.status === status)
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
          return (
            <section key={status}>
              <h3 className="text-xs font-bold uppercase tracking-wider text-[#273238] mb-2">
                {label} <span className="font-normal text-[#616f75] tabular-nums">({rows.length})</span>
              </h3>
              {rows.length === 0 ? (
                <p className="text-[#616f75] text-xs text-center py-4">No {label.toLowerCase()} deliveries.</p>
              ) : (
                <div className="space-y-2.5">
                  {rows.map((d) => {
                    const sale = findLinkedSale(d, sales);
                    const onlineOrder = findLinkedOnlineOrder(d, onlineOrders, sale);
                    const orderTotal = resolveDeliveryOrderTotal(d, sale, onlineOrder);
                    const isWebsiteOrder = Boolean(onlineOrder || d.onlineOrderCloudId || sale?.onlineOrderId);
                    const itemCount = sale?.items?.length || onlineOrder?.items?.length || 0;
                    const riderLabel = d.assignedTo || d.riderName;
                    const websiteStatusLabel = onlineOrder
                      ? STATUS_LABEL[onlineOrder.status]
                      : d.status === 'ACTIVE'
                        ? 'Out for delivery'
                        : d.status === 'COMPLETED'
                          ? 'Completed'
                          : 'Preparing';
                    const isBusy = busyId === d.id;

                    return (
                      <article
                        key={d.id}
                        className="p-3.5 bg-white rounded-2xl border border-[#e0edff] shadow-sm space-y-2.5"
                      >
                        <div className="flex justify-between items-start gap-3">
                          <div className="min-w-0 space-y-0.5">
                            <p className="font-semibold text-sm text-[#000000] flex flex-wrap items-center gap-1.5">
                              <span className="truncate">{d.customerName || 'Customer'}</span>
                              {d.saleId !== undefined && (
                                <span className="text-[11px] text-[#2941e0] font-semibold bg-[#eff6ff] border border-[#e0edff] px-2 py-0.5 rounded-[88px] tabular-nums">
                                  #{d.saleId}
                                </span>
                              )}
                              {isWebsiteOrder && (
                                <span className="text-[11px] text-[#5b3ee0] font-semibold bg-[#eff6ff] border border-[#c5b9fa] px-2 py-0.5 rounded-[88px]">
                                  Website · {websiteStatusLabel}
                                </span>
                              )}
                            </p>
                            <p className="text-xs text-[#526066] flex items-center gap-1 tabular-nums">
                              <Phone className="w-3 h-3 shrink-0" aria-hidden /> {d.customerPhone || '—'}
                            </p>
                            <p className="text-xs text-[#273238] flex items-start gap-1">
                              <MapPin className="w-3 h-3 mt-0.5 shrink-0 text-[#526066]" aria-hidden />
                              <span className="line-clamp-2">{d.customerAddress || '—'}</span>
                            </p>
                            {itemCount > 0 && (
                              <p className="text-xs text-[#526066] tabular-nums">
                                {itemCount} {itemCount === 1 ? 'item' : 'items'}
                              </p>
                            )}
                            {riderLabel && <p className="text-xs text-[#526066]">Rider: {riderLabel}</p>}
                            {d.eta && <p className="text-xs text-[#526066]">ETA: {d.eta}</p>}
                          </div>

                          <div className="text-right shrink-0 space-y-0.5">
                            <p className="text-[11px] font-medium text-[#526066]">Order Total</p>
                            <p className="font-display text-sm font-bold text-[#2941e0] tabular-nums">
                              {orderTotal !== null ? formatAmount(orderTotal) : '—'}
                            </p>
                            <p className="text-[11px] text-[#526066] tabular-nums">
                              {d.deliveryCharge > 0
                                ? `Incl. delivery ${formatAmount(d.deliveryCharge)}`
                                : 'Free delivery'}
                            </p>
                            <p className="text-[11px] text-[#616f75] tabular-nums">
                              {new Date(d.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </p>
                          </div>
                        </div>

                        {status === 'PENDING' && (
                          <div className="space-y-2 pt-2 border-t border-[#e0edff]">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              <input
                                value={rider[d.id!] ?? ''}
                                onChange={(e) => setRider((r) => ({ ...r, [d.id!]: e.target.value }))}
                                placeholder="Rider name"
                                aria-label="Rider name"
                                disabled={isBusy}
                                className="px-3 h-9 text-xs border border-[#788991] rounded-[8px] bg-white text-[#000000] placeholder:text-[#616f75] focus:outline-none focus:ring-2 focus:ring-[#2941e0] disabled:opacity-50"
                              />
                              <input
                                value={etas[d.id!] ?? ''}
                                onChange={(e) => setEtas((prev) => ({ ...prev, [d.id!]: e.target.value }))}
                                placeholder="ETA (e.g. 20 mins)"
                                aria-label="ETA"
                                disabled={isBusy}
                                className="px-3 h-9 text-xs border border-[#788991] rounded-[8px] bg-white text-[#000000] placeholder:text-[#616f75] focus:outline-none focus:ring-2 focus:ring-[#2941e0] disabled:opacity-50"
                              />
                            </div>
                            <div className="flex justify-end gap-2">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void start(d)}
                                className="bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold px-3 min-h-9 rounded-[8px] disabled:opacity-50 transition"
                              >
                                Assign & Start
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void cancel(d)}
                                className="bg-red-50 text-red-700 border border-red-300 hover:bg-red-100 text-xs font-semibold px-3 min-h-9 rounded-[8px] disabled:opacity-50 transition"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}

                        {status === 'ACTIVE' && (
                          <div className="flex justify-end gap-2 pt-2 border-t border-[#e0edff]">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void complete(d)}
                              className="bg-[#2941e0] hover:bg-[#1f35c4] text-white text-xs font-semibold px-3 min-h-9 rounded-[8px] disabled:opacity-50 transition"
                            >
                              Mark delivered
                            </button>
                          </div>
                        )}

                        {status === 'COMPLETED' && (
                          <div className="flex justify-end gap-2 pt-2 border-t border-[#e0edff]">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void remove(d)}
                              className="bg-red-50 text-red-700 border border-red-200 hover:bg-red-100 text-xs font-semibold px-3 min-h-9 rounded-[8px] disabled:opacity-50 transition"
                            >
                              Delete
                            </button>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </Modal>
  );
}
