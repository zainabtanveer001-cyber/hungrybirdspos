import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Banknote,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  ExternalLink,
  MapPin,
  Pencil,
  Phone,
  Printer,
  Search,
  Share2,
  Trash2,
  X,
} from 'lucide-react';
import { db } from '../lib/db';
import { useLive } from '../lib/useLive';
import { formatWeightShort } from '../lib/cart';
import { formatDealComponentLabel } from '../lib/deals';
import { formatAmount } from '../lib/format';
import { openCustomerWhatsAppChat } from '../lib/invoiceImage';
import { STATUS_LABEL } from '../lib/onlineOrders';
import { printReceipt } from '../lib/receipt';
import { getShiftStart } from '../lib/shift';
import {
  buildGoogleMapsSearchUrl,
  buildTelHref,
  canDeleteDelivery,
  cancelDelivery,
  completeDelivery,
  deleteCompletedDelivery,
  DELIVERY_ETA_PRESETS,
  enrichDeliveries,
  extractRecentRiders,
  filterDeliveries,
  refreshDeliveryTimings,
  startDelivery,
  summarizeDeliveries,
  toggleDeliveryCodCollected,
  updateDeliveryDetails,
} from '../lib/deliveries';
import type { DeliveryStatusTab, DeliveryTimeFilter, EnrichedDeliveryRow } from '../lib/deliveries';
import { InvoiceShareModal } from './InvoiceShareModal';
import { Modal } from './Modal';
import type { Delivery, DeliveryStatus, Sale, UserRole } from '../lib/db/types';

const COLUMNS: Array<{ status: DeliveryStatus; label: string }> = [
  { status: 'PENDING', label: 'Pending' },
  { status: 'ACTIVE', label: 'Active' },
  { status: 'COMPLETED', label: 'Completed' },
];

const STATUS_TABS: Array<{ id: DeliveryStatusTab; label: string }> = [
  { id: 'ALL', label: 'All' },
  { id: 'PENDING', label: 'Pending' },
  { id: 'ACTIVE', label: 'Active' },
  { id: 'COMPLETED', label: 'Completed' },
];

const TIME_FILTERS: Array<{ id: DeliveryTimeFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'shift', label: 'Current Shift' },
  { id: 'today', label: 'Today' },
];

const COMPLETED_PAGE_SIZE = 20;

interface EditDraft {
  riderName: string;
  eta: string;
  customerAddress: string;
  deliveryNote: string;
}

export function DeliveriesModal({
  username = 'Staff',
  role,
  onClose,
  notify,
  nowMsOverride,
}: {
  username?: string;
  role?: UserRole;
  onClose: () => void;
  notify: (message: string) => void;
  nowMsOverride?: number;
}) {
  const rawDeliveries = useLive(() => db.deliveries.toArray(), []);
  const rawSales = useLive(
    () =>
      typeof db.sales.where === 'function'
        ? db.sales.where('orderType').equals('DELIVERY').toArray()
        : db.sales.toArray(),
    [],
  );
  const rawOnlineOrders = useLive(() => db.onlineOrders.toArray(), []);
  const rawShiftStart = useLive(() => getShiftStart(), []);
  const shiftStartIso = typeof rawShiftStart === 'string' ? rawShiftStart : '';

  const deliveries = useMemo(() => rawDeliveries ?? [], [rawDeliveries]);
  const sales = useMemo(() => rawSales ?? [], [rawSales]);
  const onlineOrders = useMemo(() => rawOnlineOrders ?? [], [rawOnlineOrders]);

  const [initialNowMs] = useState(() => nowMsOverride ?? Date.now());
  const [nowMs, setNowMs] = useState(initialNowMs);
  const [search, setSearch] = useState('');
  const [statusTab, setStatusTab] = useState<DeliveryStatusTab>('ALL');
  const [timeFilter, setTimeFilter] = useState<DeliveryTimeFilter>('all');
  const [completedLimit, setCompletedLimit] = useState(COMPLETED_PAGE_SIZE);
  const [expandedIds, setExpandedIds] = useState<Set<number>>(() => new Set());
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState<EditDraft>({
    riderName: '',
    eta: '',
    customerAddress: '',
    deliveryNote: '',
  });
  const [confirmCancelId, setConfirmCancelId] = useState<number | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [shareFor, setShareFor] = useState<Sale | null>(null);
  const [rider, setRider] = useState<Record<number, string>>({});
  const [etas, setEtas] = useState<Record<number, string>>({});
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [busyId, setBusyId] = useState<number | null>(null);

  const hasOpenDeliveries = useMemo(
    () => deliveries.some((d) => d.status === 'PENDING' || d.status === 'ACTIVE'),
    [deliveries],
  );

  useEffect(() => {
    if (nowMsOverride !== undefined || !hasOpenDeliveries) return;
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [nowMsOverride, hasOpenDeliveries]);

  const effectiveNowMs = nowMsOverride ?? nowMs;
  const canDelete = canDeleteDelivery(role);

  const recentRiders = useMemo(() => extractRecentRiders(deliveries), [deliveries]);
  const baseEnriched = useMemo(
    () => enrichDeliveries(deliveries, sales, onlineOrders, initialNowMs),
    [deliveries, sales, onlineOrders, initialNowMs],
  );
  const allEnriched = useMemo(
    () => (effectiveNowMs === initialNowMs ? baseEnriched : refreshDeliveryTimings(baseEnriched, effectiveNowMs)),
    [baseEnriched, effectiveNowMs, initialNowMs],
  );
  const timeScopedRows = useMemo(
    () =>
      filterDeliveries(allEnriched, {
        timeFilter,
        shiftStartIso,
        nowMs: effectiveNowMs,
      }),
    [allEnriched, timeFilter, shiftStartIso, effectiveNowMs],
  );
  const summary = useMemo(() => summarizeDeliveries(timeScopedRows), [timeScopedRows]);
  const filteredRows = useMemo(
    () =>
      filterDeliveries(timeScopedRows, {
        query: search,
        statusTab,
        timeFilter: 'all',
        nowMs: effectiveNowMs,
      }),
    [timeScopedRows, search, statusTab, effectiveNowMs],
  );

  const visibleColumns =
    statusTab === 'ALL' ? COLUMNS : COLUMNS.filter((col) => col.status === statusTab);

  function toggleExpanded(id: number) {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function openEdit(delivery: Delivery) {
    setEditingId(delivery.id ?? null);
    setEditDraft({
      riderName: delivery.assignedTo || delivery.riderName || '',
      eta: delivery.eta || '',
      customerAddress: delivery.customerAddress || '',
      deliveryNote: delivery.deliveryNote || '',
    });
  }

  async function start(delivery: Delivery) {
    const id = delivery.id!;
    setBusyId(id);
    try {
      const { onlineOrderUpdated } = await startDelivery(delivery, {
        rider: rider[id],
        eta: etas[id],
        deliveryNote: notes[id],
        username,
      });
      setRider((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setEtas((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setNotes((prev) => {
        const next = { ...prev };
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

  async function saveEdit(delivery: Delivery) {
    const id = delivery.id!;
    setBusyId(id);
    try {
      const { onlineOrderUpdated } = await updateDeliveryDetails(delivery, {
        riderName: editDraft.riderName,
        eta: editDraft.eta,
        customerAddress: editDraft.customerAddress,
        deliveryNote: editDraft.deliveryNote,
        username,
      });
      setEditingId(null);
      notify(
        onlineOrderUpdated
          ? `Delivery #${id} updated & synced to customer website.`
          : `Delivery #${id} details updated.`,
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : `Could not update delivery #${id}.`);
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggleCod(delivery: Delivery, nextCollected: boolean) {
    const id = delivery.id!;
    setBusyId(id);
    try {
      await toggleDeliveryCodCollected(delivery, nextCollected, username);
      notify(nextCollected ? `COD marked collected for delivery #${id}.` : `COD marked pending for delivery #${id}.`);
    } catch (err) {
      notify(err instanceof Error ? err.message : `Could not update COD status for delivery #${id}.`);
    } finally {
      setBusyId(null);
    }
  }

  async function complete(delivery: Delivery) {
    const id = delivery.id!;
    setBusyId(id);
    try {
      const { onlineOrderUpdated } = await completeDelivery(delivery, username);
      setEditingId((cur) => (cur === id ? null : cur));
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
      await cancelDelivery(delivery, username);
      setConfirmCancelId(null);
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
      await deleteCompletedDelivery(delivery, username, role);
      setConfirmDeleteId(null);
      notify(`Delivery #${id} removed. Order and customer history remain saved.`);
    } catch (err) {
      notify(err instanceof Error ? err.message : `Could not delete delivery #${id}.`);
    } finally {
      setBusyId(null);
    }
  }

  async function handleCopyAddress(address: string) {
    const clean = address.trim();
    if (!clean) return;
    try {
      await navigator.clipboard.writeText(clean);
      notify('Delivery address copied.');
    } catch {
      notify('Could not copy address — clipboard blocked.');
    }
  }

  async function handleReprint(sale: Sale) {
    try {
      const how = await printReceipt(sale);
      notify(how === 'browser' ? `Printing Order #${sale.id} from browser.` : `Reprinted Order #${sale.id}.`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to reprint receipt.');
    }
  }

  function renderDeliveryCard(row: EnrichedDeliveryRow) {
    const { delivery: d, sale, onlineOrder, orderTotal, orderCode, isWebsiteOrder, payment, timing, itemPreview } =
      row;
    const id = d.id!;
    const riderLabel = d.assignedTo || d.riderName;
    const websiteStatusLabel = onlineOrder
      ? STATUS_LABEL[onlineOrder.status]
      : d.status === 'ACTIVE'
        ? 'Out for delivery'
        : d.status === 'COMPLETED'
          ? 'Completed'
          : 'Preparing';
    const isBusy = busyId === id;
    const isExpanded = expandedIds.has(id);
    const isEditing = editingId === id;
    const isConfirmingCancel = confirmCancelId === id;
    const isConfirmingDelete = confirmDeleteId === id;
    const telHref = buildTelHref(d.customerPhone);
    const mapsUrl = buildGoogleMapsSearchUrl(d.customerAddress);

    const timerClass =
      d.status === 'COMPLETED'
        ? 'bg-slate-100 text-slate-700 border-slate-200'
        : timing.urgency === 'red'
          ? 'bg-red-50 text-red-700 border-red-300'
          : timing.urgency === 'amber'
            ? 'bg-amber-50 text-amber-900 border-amber-300'
            : 'bg-[#eff6ff] text-[#2941e0] border-[#c7d9ff]';

    const cardBorder =
      d.status !== 'COMPLETED' && timing.urgency === 'red'
        ? 'border-red-300'
        : d.status !== 'COMPLETED' && timing.urgency === 'amber'
          ? 'border-amber-300'
          : 'border-[#e0edff]';

    const codCollectedTime = d.codCollectedAt
      ? new Date(d.codCollectedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : '';

    return (
      <article key={id} className={`p-3.5 bg-white rounded-2xl border ${cardBorder} shadow-sm space-y-2.5`}>
        <div className="flex justify-between items-start gap-3">
          <div className="min-w-0 space-y-1">
            <div className="font-semibold text-sm text-[#000000] flex flex-wrap items-center gap-1.5">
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
              {payment.isPrepaid ? (
                <span className="text-[11px] font-semibold px-2 py-0.5 rounded-[88px] bg-emerald-50 border border-emerald-200 text-emerald-800">
                  Prepaid ({payment.modeLabel})
                </span>
              ) : payment.codCollected ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-[88px] bg-emerald-50 border border-emerald-200 text-emerald-800 tabular-nums">
                  <Check className="w-3 h-3" aria-hidden />
                  COD Collected · {formatAmount(payment.codAmount)}
                </span>
              ) : payment.hasCod ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-[88px] bg-amber-50 border border-amber-300 text-amber-950 tabular-nums">
                  <Banknote className="w-3 h-3 text-amber-700" aria-hidden />
                  COD · Collect {formatAmount(payment.codAmount)}
                </span>
              ) : null}
              <span
                className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-[88px] border tabular-nums ${timerClass}`}
              >
                {d.status !== 'COMPLETED' && timing.urgency === 'red' ? (
                  <AlertTriangle className="w-3 h-3" aria-hidden />
                ) : (
                  <Clock className="w-3 h-3" aria-hidden />
                )}
                {d.status === 'COMPLETED'
                  ? `Delivered in ${timing.elapsedLabel}`
                  : timing.urgency === 'red'
                    ? `${timing.elapsedLabel} · ${timing.etaExceeded ? 'ETA Exceeded' : 'Overdue'}`
                    : timing.urgency === 'amber'
                      ? `${timing.elapsedLabel} · Delayed`
                      : timing.elapsedLabel}
              </span>
            </div>

            <p className="text-xs text-[#526066] flex items-center gap-1 tabular-nums">
              <Phone className="w-3 h-3 shrink-0" aria-hidden /> {d.customerPhone || '—'}
            </p>
            <p className="text-xs text-[#273238] flex items-start gap-1">
              <MapPin className="w-3 h-3 mt-0.5 shrink-0 text-[#526066]" aria-hidden />
              <span className="line-clamp-2">{d.customerAddress || '—'}</span>
            </p>
            {d.deliveryNote && (
              <p className="text-[11px] text-[#1f35c4] bg-[#eff6ff] border border-[#c7d9ff] rounded-lg px-2 py-1">
                <strong>Note:</strong> {d.deliveryNote}
              </p>
            )}
            {itemPreview.totalItems > 0 && (
              <p className="text-xs text-[#526066] tabular-nums">
                <strong className="text-[#273238]">
                  {itemPreview.totalItems} {itemPreview.totalItems === 1 ? 'item' : 'items'}
                </strong>
                {itemPreview.previewLabels.length > 0 && (
                  <span>
                    {' · '}
                    {itemPreview.previewLabels.join(', ')}
                    {itemPreview.remainingCount > 0 ? ` +${itemPreview.remainingCount} more` : ''}
                  </span>
                )}
              </p>
            )}
            {(riderLabel || d.eta) && (
              <p className="text-xs text-[#526066] flex flex-wrap items-center gap-x-2">
                {riderLabel && <span>Rider: {riderLabel}</span>}
                {d.eta && <span>ETA: {d.eta}</span>}
              </p>
            )}
            <p className="text-[11px] text-[#616f75] tabular-nums">
              Ordered {timing.orderedAtLabel}
              {timing.dispatchedAtLabel ? ` → Dispatched ${timing.dispatchedAtLabel}` : ''}
              {timing.completedAtLabel ? ` → Delivered ${timing.completedAtLabel}` : ''}
            </p>
          </div>

          <div className="text-right shrink-0 space-y-0.5">
            <p className="text-[11px] font-medium text-[#526066]">Order Total</p>
            <p className="font-display text-sm font-bold text-[#2941e0] tabular-nums">
              {orderTotal !== null ? formatAmount(orderTotal) : '—'}
            </p>
            <p className="text-[11px] text-[#526066] tabular-nums">
              {d.deliveryCharge > 0 ? `Incl. delivery ${formatAmount(d.deliveryCharge)}` : 'Free delivery'}
            </p>
            <p className="text-[11px] text-[#616f75] tabular-nums">{orderCode}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[#e0edff]">
          {telHref && (
            <a
              href={telHref}
              className="inline-flex items-center gap-1 px-2.5 min-h-8 rounded-[8px] border border-[#788991] bg-white hover:bg-[#eff6ff] text-[11px] font-semibold text-[#273238] transition"
            >
              <Phone className="w-3 h-3" aria-hidden /> Call
            </a>
          )}
          {(sale || d.customerPhone) && (
            <button
              type="button"
              onClick={() => (sale ? setShareFor(sale) : openCustomerWhatsAppChat(d.customerPhone))}
              className="inline-flex items-center gap-1 px-2.5 min-h-8 rounded-[8px] border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-[11px] font-semibold text-emerald-800 transition"
            >
              <Share2 className="w-3 h-3" aria-hidden /> Share PNG
            </button>
          )}
          {sale && (
            <button
              type="button"
              onClick={() => void handleReprint(sale)}
              className="inline-flex items-center gap-1 px-2.5 min-h-8 rounded-[8px] border border-[#788991] bg-white hover:bg-[#eff6ff] text-[11px] font-semibold text-[#273238] transition"
            >
              <Printer className="w-3 h-3" aria-hidden /> Reprint
            </button>
          )}
          {d.customerAddress && (
            <button
              type="button"
              onClick={() => void handleCopyAddress(d.customerAddress)}
              className="inline-flex items-center gap-1 px-2.5 min-h-8 rounded-[8px] border border-[#788991] bg-white hover:bg-[#eff6ff] text-[11px] font-semibold text-[#273238] transition"
            >
              <Copy className="w-3 h-3" aria-hidden /> Copy Address
            </button>
          )}
          {mapsUrl && (
            <a
              href={mapsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-2.5 min-h-8 rounded-[8px] border border-[#c7d9ff] bg-[#eff6ff] hover:bg-[#dbeafe] text-[11px] font-semibold text-[#2941e0] transition"
            >
              <ExternalLink className="w-3 h-3" aria-hidden /> Maps
            </a>
          )}
          <button
            type="button"
            aria-expanded={isExpanded}
            onClick={() => toggleExpanded(id)}
            className="inline-flex items-center gap-1 px-2.5 min-h-8 rounded-[8px] border border-[#788991] bg-white hover:bg-[#eff6ff] text-[11px] font-semibold text-[#273238] transition"
          >
            {isExpanded ? (
              <>
                <ChevronUp className="w-3 h-3" aria-hidden /> Hide details
              </>
            ) : (
              <>
                <ChevronDown className="w-3 h-3" aria-hidden /> Details
              </>
            )}
          </button>
          {(d.status === 'ACTIVE' || d.status === 'COMPLETED') && payment.hasCod && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void handleToggleCod(d, !payment.codCollected)}
              className={`inline-flex items-center gap-1 px-2.5 min-h-8 rounded-[8px] border text-[11px] font-semibold disabled:opacity-50 transition ml-auto ${
                payment.codCollected
                  ? 'border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800'
                  : 'border-amber-400 bg-amber-50 hover:bg-amber-100 text-amber-950'
              }`}
            >
              {payment.codCollected ? (
                <>
                  <Check className="w-3 h-3" aria-hidden /> Cash Collected
                </>
              ) : (
                <>
                  <Banknote className="w-3 h-3" aria-hidden /> Mark Cash Collected
                </>
              )}
            </button>
          )}
        </div>

        {isExpanded && (
          <div className="p-3 rounded-xl bg-[#f8fafd] border border-[#e0edff] space-y-2.5 text-xs">
            <div className="space-y-1.5">
              <p className="text-[11px] font-bold uppercase tracking-wide text-[#273238]">Order items</p>
              {itemPreview.items.length === 0 ? (
                <p className="text-[#616f75]">No itemized order details stored for this delivery.</p>
              ) : (
                <ul className="space-y-1">
                  {itemPreview.items.map((item, idx) => (
                    <li key={`${item.id}-${idx}`} className="border-b border-[#e0edff]/70 last:border-b-0 pb-1 last:pb-0">
                      <div className="flex justify-between gap-2">
                        <span className="font-medium text-[#000000]">
                          {item.weightKg && item.weightKg > 0
                            ? `${formatWeightShort(item.weightKg)} ${item.name}`
                            : `${item.qty}× ${item.name}`}
                        </span>
                        <strong className="tabular-nums shrink-0 text-[#000000]">
                          {formatAmount(Number(item.price) * Number(item.qty))}
                        </strong>
                      </div>
                      {item.dealItems?.map((comp, ci) => (
                        <p key={ci} className="text-[11px] text-[#526066] pl-3">
                          - {formatDealComponentLabel(comp, Number(item.qty) || 1)}
                        </p>
                      ))}
                      {item.modifiers && item.modifiers.length > 0 && (
                        <p className="text-[11px] text-[#526066] pl-3">
                          + {item.modifiers.map((m) => m.name).join(', ')}
                        </p>
                      )}
                      {item.note && <p className="text-[11px] text-[#1f35c4] italic pl-3">Note: {item.note}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="pt-2 border-t border-[#e0edff] space-y-1 text-[11px] text-[#526066] tabular-nums">
              {sale && (
                <>
                  <div className="flex justify-between">
                    <span>Subtotal</span>
                    <strong className="text-[#000000]">{formatAmount(sale.subtotal)}</strong>
                  </div>
                  {(Number(sale.discountAmount) || 0) > 0 && (
                    <div className="flex justify-between text-red-700">
                      <span>Discount</span>
                      <strong>-{formatAmount(sale.discountAmount)}</strong>
                    </div>
                  )}
                  {(Number(sale.loyaltyDiscount) || 0) > 0 && (
                    <div className="flex justify-between text-red-700">
                      <span>Loyalty discount</span>
                      <strong>-{formatAmount(sale.loyaltyDiscount || 0)}</strong>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span>Delivery charge</span>
                    <strong className="text-[#000000]">{formatAmount(sale.deliveryCharge)}</strong>
                  </div>
                  {(Number(sale.packingCharge) || 0) > 0 && (
                    <div className="flex justify-between">
                      <span>Packing</span>
                      <strong className="text-[#000000]">{formatAmount(sale.packingCharge)}</strong>
                    </div>
                  )}
                  {(Number(sale.taxAmount) || 0) > 0 && (
                    <div className="flex justify-between">
                      <span>Tax</span>
                      <strong className="text-[#000000]">{formatAmount(sale.taxAmount)}</strong>
                    </div>
                  )}
                  {(Number(sale.otherCharge) || 0) > 0 && (
                    <div className="flex justify-between">
                      <span>Other charges</span>
                      <strong className="text-[#000000]">{formatAmount(sale.otherCharge)}</strong>
                    </div>
                  )}
                  {(Number(sale.refundedAmount) || 0) > 0 && (
                    <div className="flex justify-between text-red-700">
                      <span>Refunded</span>
                      <strong>-{formatAmount(sale.refundedAmount || 0)}</strong>
                    </div>
                  )}
                </>
              )}
              <div className="flex justify-between text-xs font-bold text-[#000000] pt-1 border-t border-[#e0edff]">
                <span>Order Total</span>
                <span className="text-[#2941e0]">{orderTotal !== null ? formatAmount(orderTotal) : '—'}</span>
              </div>
              <div className="flex justify-between pt-1">
                <span>Payment</span>
                <strong className="text-[#273238]">{payment.paymentSummary}</strong>
              </div>
              {payment.hasCod && (
                <div className="flex justify-between">
                  <span>COD status</span>
                  <strong className={payment.codCollected ? 'text-emerald-800' : 'text-amber-900'}>
                    {payment.codCollected
                      ? `Collected${d.codCollectedBy ? ` by ${d.codCollectedBy}` : ''}${codCollectedTime ? ` at ${codCollectedTime}` : ''}`
                      : `Pending (${formatAmount(payment.codAmount)})`}
                  </strong>
                </div>
              )}
            </div>
          </div>
        )}

        {d.status === 'PENDING' && (
          <div className="space-y-2 pt-2 border-t border-[#e0edff]">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input
                list="recentDeliveryRiders"
                value={rider[id] ?? ''}
                onChange={(e) => setRider((prev) => ({ ...prev, [id]: e.target.value }))}
                placeholder="Rider name"
                aria-label="Rider name"
                disabled={isBusy}
                className="px-3 h-9 text-xs border border-[#788991] rounded-[8px] bg-white text-[#000000] placeholder:text-[#616f75] focus:outline-none focus:ring-2 focus:ring-[#2941e0] disabled:opacity-50"
              />
              <input
                value={etas[id] ?? ''}
                onChange={(e) => setEtas((prev) => ({ ...prev, [id]: e.target.value }))}
                placeholder="ETA (e.g. 25 mins)"
                aria-label="ETA"
                disabled={isBusy}
                className="px-3 h-9 text-xs border border-[#788991] rounded-[8px] bg-white text-[#000000] placeholder:text-[#616f75] focus:outline-none focus:ring-2 focus:ring-[#2941e0] disabled:opacity-50"
              />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-medium text-[#526066]">Quick ETA:</span>
              {DELIVERY_ETA_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  disabled={isBusy}
                  onClick={() => setEtas((prev) => ({ ...prev, [id]: preset }))}
                  className={`px-2 h-7 rounded-[6px] border text-[11px] font-semibold transition ${
                    etas[id] === preset
                      ? 'bg-[#2941e0] border-[#2941e0] text-white'
                      : 'bg-white border-[#c7d9ff] text-[#2941e0] hover:bg-[#eff6ff]'
                  }`}
                >
                  {preset.replace(' mins', 'm')}
                </button>
              ))}
            </div>
            <input
              value={notes[id] ?? ''}
              onChange={(e) => setNotes((prev) => ({ ...prev, [id]: e.target.value }))}
              placeholder="Delivery note / landmark (optional)"
              aria-label="Delivery note"
              disabled={isBusy}
              className="w-full px-3 h-9 text-xs border border-[#788991] rounded-[8px] bg-white text-[#000000] placeholder:text-[#616f75] focus:outline-none focus:ring-2 focus:ring-[#2941e0] disabled:opacity-50"
            />
            {isConfirmingCancel ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs">
                <span className="font-semibold text-red-800">Cancel this pending delivery?</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => setConfirmCancelId(null)}
                    className="px-2.5 h-8 rounded-[6px] border border-[#788991] bg-white text-[#273238] font-semibold"
                  >
                    Keep
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void cancel(d)}
                    className="px-2.5 h-8 rounded-[6px] bg-red-600 hover:bg-red-700 text-white font-semibold disabled:opacity-50"
                  >
                    Confirm Cancel
                  </button>
                </div>
              </div>
            ) : (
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
                  onClick={() => setConfirmCancelId(id)}
                  className="bg-red-50 text-red-700 border border-red-300 hover:bg-red-100 text-xs font-semibold px-3 min-h-9 rounded-[8px] disabled:opacity-50 transition"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        )}

        {d.status === 'ACTIVE' && (
          <div className="space-y-2 pt-2 border-t border-[#e0edff]">
            {isEditing ? (
              <div className="p-3 rounded-xl bg-[#f8fafd] border border-[#c7d9ff] space-y-2 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    list="recentDeliveryRiders"
                    value={editDraft.riderName}
                    onChange={(e) => setEditDraft((prev) => ({ ...prev, riderName: e.target.value }))}
                    placeholder="Rider name"
                    aria-label="Edit rider name"
                    disabled={isBusy}
                    className="px-2.5 h-9 border border-[#788991] rounded-[8px] bg-white text-[#000000]"
                  />
                  <input
                    value={editDraft.eta}
                    onChange={(e) => setEditDraft((prev) => ({ ...prev, eta: e.target.value }))}
                    placeholder="ETA (e.g. 25 mins)"
                    aria-label="Edit ETA"
                    disabled={isBusy}
                    className="px-2.5 h-9 border border-[#788991] rounded-[8px] bg-white text-[#000000]"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-medium text-[#526066]">Quick ETA:</span>
                  {DELIVERY_ETA_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      disabled={isBusy}
                      onClick={() => setEditDraft((prev) => ({ ...prev, eta: preset }))}
                      className={`px-2 h-7 rounded-[6px] border text-[11px] font-semibold transition ${
                        editDraft.eta === preset
                          ? 'bg-[#2941e0] border-[#2941e0] text-white'
                          : 'bg-white border-[#c7d9ff] text-[#2941e0] hover:bg-[#eff6ff]'
                      }`}
                    >
                      {preset.replace(' mins', 'm')}
                    </button>
                  ))}
                </div>
                <input
                  value={editDraft.customerAddress}
                  onChange={(e) => setEditDraft((prev) => ({ ...prev, customerAddress: e.target.value }))}
                  placeholder="Delivery address"
                  aria-label="Edit delivery address"
                  disabled={isBusy}
                  className="w-full px-2.5 h-9 border border-[#788991] rounded-[8px] bg-white text-[#000000]"
                />
                <input
                  value={editDraft.deliveryNote}
                  onChange={(e) => setEditDraft((prev) => ({ ...prev, deliveryNote: e.target.value }))}
                  placeholder="Delivery note / landmark (optional)"
                  aria-label="Edit delivery note"
                  disabled={isBusy}
                  className="w-full px-2.5 h-9 border border-[#788991] rounded-[8px] bg-white text-[#000000]"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => setEditingId(null)}
                    className="px-3 h-8 rounded-[8px] border border-[#788991] bg-white text-[#273238] font-semibold"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void saveEdit(d)}
                    className="px-3 h-8 rounded-[8px] bg-[#2941e0] hover:bg-[#1f35c4] text-white font-semibold disabled:opacity-50"
                  >
                    Save Changes
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => openEdit(d)}
                  className="inline-flex items-center gap-1 bg-[#eff6ff] hover:bg-[#dbeafe] text-[#2941e0] border border-[#c7d9ff] text-xs font-semibold px-3 min-h-9 rounded-[8px] disabled:opacity-50 transition"
                >
                  <Pencil className="w-3.5 h-3.5" aria-hidden /> Edit
                </button>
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
          </div>
        )}

        {d.status === 'COMPLETED' && canDelete && (
          <div className="pt-2 border-t border-[#e0edff]">
            {isConfirmingDelete ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs">
                <span className="font-semibold text-red-800">
                  Remove this completed delivery entry? Order &amp; customer history stay permanently saved.
                </span>
                <div className="flex items-center gap-1.5 ml-auto">
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => setConfirmDeleteId(null)}
                    className="px-2.5 h-8 rounded-[6px] border border-[#788991] bg-white text-[#273238] font-semibold"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void remove(d)}
                    className="px-2.5 h-8 rounded-[6px] bg-red-600 hover:bg-red-700 text-white font-semibold disabled:opacity-50"
                  >
                    Confirm Delete
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => setConfirmDeleteId(id)}
                  className="inline-flex items-center gap-1 bg-red-50 text-red-700 border border-red-200 hover:bg-red-100 text-xs font-semibold px-3 min-h-9 rounded-[8px] disabled:opacity-50 transition"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden /> Delete
                </button>
              </div>
            )}
          </div>
        )}
      </article>
    );
  }

  return (
    <>
      <Modal title="Delivery Management" onClose={onClose} wide closeDisabled={Boolean(shareFor)}>
        <div className="space-y-4">
          <datalist id="recentDeliveryRiders">
            {recentRiders.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>

          <div className="grid grid-cols-3 gap-2 text-xs">
            <div className="p-2.5 rounded-xl border border-[#e0edff] bg-[#f8fafd]">
              <p className="text-[11px] text-[#526066]">Pending</p>
              <p className="font-display text-base font-bold text-[#000000] tabular-nums">{summary.pendingCount}</p>
            </div>
            <div className="p-2.5 rounded-xl border border-[#c7d9ff] bg-[#eff6ff]">
              <p className="text-[11px] text-[#2941e0]">Active</p>
              <p className="font-display text-base font-bold text-[#2941e0] tabular-nums">{summary.activeCount}</p>
              {summary.delayedCount > 0 && (
                <p className="text-[10px] font-semibold text-red-700 tabular-nums">{summary.delayedCount} delayed</p>
              )}
            </div>
            <div className="p-2.5 rounded-xl border border-emerald-200 bg-emerald-50">
              <p className="text-[11px] text-emerald-800">Delivered</p>
              <p className="font-display text-base font-bold text-emerald-900 tabular-nums">
                {summary.completedCount}
              </p>
            </div>
          </div>

          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-4 h-4 text-[#526066] absolute left-3 top-1/2 -translate-y-1/2" aria-hidden />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setCompletedLimit(COMPLETED_PAGE_SIZE);
                  }}
                  placeholder="Search order #, customer, phone, address, or rider..."
                  aria-label="Search deliveries"
                  className="w-full pl-9 pr-8 h-9 text-xs border border-[#788991] rounded-[10px] bg-white text-[#000000] placeholder:text-[#616f75] focus:outline-none focus:ring-2 focus:ring-[#2941e0]"
                />
                {search && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => {
                      setSearch('');
                      setCompletedLimit(COMPLETED_PAGE_SIZE);
                    }}
                    className="absolute right-2 top-1/2 -translate-y-1/2 w-6 h-6 rounded flex items-center justify-center text-[#526066] hover:bg-[#eff6ff]"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden />
                  </button>
                )}
              </div>
              <div role="group" aria-label="Filter deliveries by date" className="inline-flex rounded-[8px] border border-[#e0edff] bg-[#f8fafd] p-0.5">
                {TIME_FILTERS.map((tf) => (
                  <button
                    key={tf.id}
                    type="button"
                    aria-pressed={timeFilter === tf.id}
                    onClick={() => {
                      setTimeFilter(tf.id);
                      setCompletedLimit(COMPLETED_PAGE_SIZE);
                    }}
                    className={`px-2.5 h-8 rounded-[6px] text-[11px] font-semibold transition ${
                      timeFilter === tf.id ? 'bg-[#2941e0] text-white' : 'text-[#273238] hover:bg-white'
                    }`}
                  >
                    {tf.label}
                  </button>
                ))}
              </div>
            </div>

            <div role="group" aria-label="Filter deliveries by status" className="flex flex-wrap gap-1.5">
              {STATUS_TABS.map((tab) => {
                const count =
                  tab.id === 'ALL'
                    ? timeScopedRows.length
                    : tab.id === 'PENDING'
                      ? summary.pendingCount
                      : tab.id === 'ACTIVE'
                        ? summary.activeCount
                        : summary.completedCount;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    aria-pressed={statusTab === tab.id}
                    onClick={() => {
                      setStatusTab(tab.id);
                      setCompletedLimit(COMPLETED_PAGE_SIZE);
                    }}
                    className={`px-3 h-8 rounded-[88px] border text-xs font-semibold tabular-nums transition ${
                      statusTab === tab.id
                        ? 'bg-[#2941e0] border-[#2941e0] text-white'
                        : 'bg-white border-[#e0edff] text-[#273238] hover:border-[#2941e0]'
                    }`}
                  >
                    {tab.label} ({count})
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-5">
            {visibleColumns.map(({ status, label }) => {
              const rows = filteredRows.filter((r) => r.delivery.status === status);
              const visibleRows = status === 'COMPLETED' ? rows.slice(0, completedLimit) : rows;
              const hiddenCount = rows.length - visibleRows.length;
              return (
                <section key={status}>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-[#273238] mb-2">
                    {label} <span className="font-normal text-[#616f75] tabular-nums">({rows.length})</span>
                  </h3>
                  {rows.length === 0 ? (
                    <p className="text-[#616f75] text-xs text-center py-4">No {label.toLowerCase()} deliveries.</p>
                  ) : (
                    <div className="space-y-2.5">
                      {visibleRows.map(renderDeliveryCard)}
                      {status === 'COMPLETED' && hiddenCount > 0 && (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#e0edff] text-xs">
                          <span className="text-[#526066] tabular-nums">
                            Showing <strong className="text-[#000000]">{visibleRows.length}</strong> of{' '}
                            <strong className="text-[#000000]">{rows.length}</strong> completed deliveries
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setCompletedLimit((limit) => limit + COMPLETED_PAGE_SIZE)}
                              className="px-3 h-8 rounded-[8px] border border-[#2941e0] bg-[#eff6ff] hover:bg-[#dbeafe] text-[#2941e0] font-semibold transition"
                            >
                              Load {Math.min(COMPLETED_PAGE_SIZE, hiddenCount)} more
                            </button>
                            <button
                              type="button"
                              onClick={() => setCompletedLimit(rows.length)}
                              className="px-3 h-8 rounded-[8px] border border-[#788991] bg-white hover:bg-[#eff6ff] text-[#273238] font-semibold transition"
                            >
                              Show all ({rows.length})
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        </div>
      </Modal>

      {shareFor && (
        <InvoiceShareModal
          sale={shareFor}
          username={username}
          notify={notify}
          onClose={() => setShareFor(null)}
        />
      )}
    </>
  );
}
