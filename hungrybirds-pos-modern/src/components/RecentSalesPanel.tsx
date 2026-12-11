import { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  CreditCard,
  Globe,
  MapPin,
  Pencil,
  Printer,
  ReceiptText,
  Share2,
  User,
} from 'lucide-react';
import { db } from '../lib/db';
import type { OrderType, Sale, UserRole } from '../lib/db/types';
import { formatAmount } from '../lib/format';
import {
  RECENT_SALES_LIMIT,
  buildRecentSaleSummary,
  filterRecentSales,
  summarizeRecentSalesHeader,
} from '../lib/recentSales';
import type { RecentSaleSummary, RecentSalesFilter } from '../lib/recentSales';
import { useLive } from '../lib/useLive';
import { OwnerPinModal } from './OwnerPinModal';

export interface RecentSalesPanelProps {
  role: UserRole;
  onManage: () => void;
  onReprint: (sale: Sale) => void;
  onShare: (sale: Sale) => void;
  onEdit?: (sale: Sale) => void | Promise<void>;
  hasCartItems?: boolean;
  /** Optional list used in deterministic SSR/unit tests; in runtime loads latest 15 live from Dexie. */
  sales?: Sale[];
  initialFilter?: RecentSalesFilter;
  initialExpandedId?: number | string | null;
  initialConfirmEditId?: number | string | null;
}

const FILTER_OPTIONS: ReadonlyArray<{ key: RecentSalesFilter; label: string }> = [
  { key: 'ALL', label: 'All' },
  { key: 'DINE_IN', label: 'Dine In' },
  { key: 'TAKEAWAY', label: 'Takeaway' },
  { key: 'DELIVERY', label: 'Delivery' },
];

function orderTypeBadgeClass(orderType: OrderType): string {
  if (orderType === 'DELIVERY') {
    return 'bg-[#f3f0ff] text-[#5b3ee0] border-[#c5b9fa]';
  }
  if (orderType === 'TAKEAWAY') {
    return 'bg-[#f4f4f5] text-[#273238] border-[#d4d4d8]';
  }
  return 'bg-[#eff6ff] text-[#2941e0] border-[#c7d9ff]';
}

function customerSummaryText(summary: RecentSaleSummary): string {
  if (summary.customerName && summary.customerPhone) {
    return `${summary.customerName} · ${summary.customerPhone}`;
  }
  return summary.customerName || summary.customerPhone || 'Walk-in customer';
}

function SaleDetailsBreakdown({ summary }: { summary: RecentSaleSummary }) {
  const { hideTotals } = summary;
  return (
    <div className="border-t border-[#e0edff] bg-white p-3 space-y-3 text-xs">
      <div>
        <h4 className="text-[11px] font-semibold uppercase tracking-wide text-[#526066] mb-1.5">
          Order Items ({summary.totalQty})
        </h4>
        <ul className="divide-y divide-[#f1f5f9] rounded-lg border border-[#e0edff] bg-[#f8fafd]/60">
          {summary.lines.map((line) => (
            <li key={line.key} className="px-2.5 py-2 space-y-1">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold text-[#000000]">
                      {line.weightLabel ? `${line.weightLabel} ` : `${line.qty}× `}
                      {line.name}
                    </span>
                    {line.isDeal && (
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-[#eff6ff] text-[#2941e0] text-[10px] font-semibold">
                        Deal
                      </span>
                    )}
                    {line.refundedQty > 0 && (
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-red-50 text-red-700 border border-red-200 text-[10px] font-semibold">
                        Refunded ×{line.refundedQty}
                      </span>
                    )}
                  </div>
                  {line.modifiers.length > 0 && (
                    <p className="text-[11px] text-[#526066] mt-0.5">+ {line.modifiers.join(', ')}</p>
                  )}
                  {line.dealComponents.length > 0 && (
                    <p className="text-[11px] text-[#526066] mt-0.5">
                      Includes: {line.dealComponents.join(', ')}
                    </p>
                  )}
                  {line.note && (
                    <p className="text-[11px] text-[#92400e] mt-0.5">Note: {line.note}</p>
                  )}
                  {line.priceVariance && !hideTotals && (
                    <p className="text-[11px] font-medium text-[#526066] mt-0.5">
                      Was {formatAmount(line.priceVariance.originalUnit)} ·{' '}
                      <span
                        className={
                          line.priceVariance.totalDiff >= 0
                            ? 'text-emerald-800 font-semibold'
                            : 'text-red-700 font-semibold'
                        }
                      >
                        {line.priceVariance.totalDiff >= 0 ? 'Profit +' : 'Loss -'}
                        {formatAmount(Math.abs(line.priceVariance.totalDiff))}
                      </span>
                      {line.priceVariance.note ? ` · ${line.priceVariance.note}` : ''}
                    </p>
                  )}
                </div>
                {!hideTotals && (
                  <span className="font-semibold text-[#000000] tabular-nums shrink-0">
                    {formatAmount(line.lineTotal)}
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="rounded-lg border border-[#e0edff] bg-[#f8fafd] p-2.5 space-y-1.5">
          <h4 className="text-[11px] font-semibold uppercase tracking-wide text-[#526066]">
            Customer &amp; Order Details
          </h4>
          <p className="text-[#273238]">
            <span className="text-[#526066]">Recorded:</span>{' '}
            <span className="font-medium tabular-nums">{summary.fullTimestampLabel}</span>
          </p>
          <p className="text-[#273238]">
            <span className="text-[#526066]">Staff:</span>{' '}
            <span className="font-medium">{summary.staffName}</span>
          </p>
          <p className="text-[#273238]">
            <span className="text-[#526066]">Customer:</span>{' '}
            <span className="font-medium">{customerSummaryText(summary)}</span>
          </p>
          {summary.customerAddress && (
            <p className="text-[#273238] flex items-start gap-1">
              <MapPin className="w-3.5 h-3.5 text-[#526066] shrink-0 mt-0.5" aria-hidden />
              <span>{summary.customerAddress}</span>
            </p>
          )}
          {(summary.isWebsiteOrder || summary.deliveryStatusLabel) && (
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {summary.isWebsiteOrder && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#eff6ff] text-[#2941e0] text-[11px] font-semibold">
                  <Globe className="w-3 h-3" aria-hidden /> Website Order
                </span>
              )}
              {summary.deliveryStatusLabel && (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-[#f3f0ff] text-[#5b3ee0] text-[11px] font-semibold">
                  {summary.deliveryStatusLabel}
                </span>
              )}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-[#e0edff] bg-[#f8fafd] p-2.5 space-y-1.5">
          <h4 className="text-[11px] font-semibold uppercase tracking-wide text-[#526066]">
            Bill &amp; Payment
          </h4>
          {hideTotals ? (
            <div className="space-y-1.5">
              <p className="text-[#273238] flex items-center gap-1.5">
                <CreditCard className="w-3.5 h-3.5 text-[#526066]" aria-hidden />
                <span>
                  Paid via: <strong className="font-semibold text-[#000000]">{summary.paymentLabel}</strong>
                </span>
              </p>
              <p className="inline-block text-[11px] font-medium text-[#526066] bg-white border border-[#d4d4d8] rounded-md px-2 py-1">
                Amounts hidden (Blind Cash Close)
              </p>
            </div>
          ) : (
            <div className="space-y-1 tabular-nums">
              <div className="flex justify-between text-[#273238]">
                <span>Subtotal</span>
                <span className="font-medium">{formatAmount(summary.subtotal)}</span>
              </div>
              {summary.discountAmount > 0 && (
                <div className="flex justify-between text-emerald-800">
                  <span>
                    Discount{summary.discountPercent > 0 ? ` (${summary.discountPercent}%)` : ''}
                  </span>
                  <span className="font-medium">-{formatAmount(summary.discountAmount)}</span>
                </div>
              )}
              {summary.loyaltyDiscount > 0 && (
                <div className="flex justify-between text-emerald-800">
                  <span>Loyalty Discount</span>
                  <span className="font-medium">-{formatAmount(summary.loyaltyDiscount)}</span>
                </div>
              )}
              {summary.deliveryCharge > 0 && (
                <div className="flex justify-between text-[#273238]">
                  <span>Delivery Fee</span>
                  <span className="font-medium">{formatAmount(summary.deliveryCharge)}</span>
                </div>
              )}
              {summary.packingCharge > 0 && (
                <div className="flex justify-between text-[#273238]">
                  <span>Packing Fee</span>
                  <span className="font-medium">{formatAmount(summary.packingCharge)}</span>
                </div>
              )}
              {summary.taxAmount > 0 && (
                <div className="flex justify-between text-[#273238]">
                  <span>Tax{summary.taxPercent > 0 ? ` (${summary.taxPercent}%)` : ''}</span>
                  <span className="font-medium">{formatAmount(summary.taxAmount)}</span>
                </div>
              )}
              {summary.otherCharge > 0 && (
                <div className="flex justify-between text-[#273238]">
                  <span>Other Charges</span>
                  <span className="font-medium">{formatAmount(summary.otherCharge)}</span>
                </div>
              )}
              {summary.refundedAmount > 0 && (
                <div className="flex justify-between text-red-700">
                  <span>Refunded</span>
                  <span className="font-semibold">-{formatAmount(summary.refundedAmount)}</span>
                </div>
              )}
              <div className="flex justify-between border-t border-[#d4d4d8] pt-1 font-bold text-[#000000]">
                <span>{summary.refundedAmount > 0 ? 'Net Total' : 'Total'}</span>
                <span>{formatAmount(summary.netTotal)}</span>
              </div>
              {summary.payments.length > 0 && (
                <div className="border-t border-[#e0edff] pt-1.5 space-y-0.5 text-[11px] text-[#526066]">
                  {summary.payments.map((payment, idx) => (
                    <div key={`${payment.method}-${idx}`} className="flex flex-wrap justify-between gap-2">
                      <span className="font-semibold text-[#273238]">{payment.method}</span>
                      <span>
                        {formatAmount(payment.amount)}
                        {payment.method === 'Cash' && payment.cashGiven != null && payment.cashGiven > 0
                          ? ` (Received ${formatAmount(payment.cashGiven)} · Change ${formatAmount(payment.change || 0)})`
                          : ''}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              {summary.refunds.length > 0 && (
                <div className="border-t border-red-200 pt-1.5 space-y-0.5 text-[11px] text-red-700">
                  {summary.refunds.map((rf, idx) => (
                    <p key={`${rf.timestamp}-${idx}`}>
                      Refund {formatAmount(rf.amount)}
                      {rf.method ? ` (${rf.method})` : ''}
                      {rf.reason ? ` — ${rf.reason}` : ''}
                    </p>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Full-width, expandable Recent Sales panel showing at-a-glance order summaries
 * and click-to-expand itemized breakdowns while enforcing Blind Close and Owner-only RBAC rules.
 */
export function RecentSalesPanel({
  role,
  onManage,
  onReprint,
  onShare,
  onEdit,
  hasCartItems = false,
  sales: salesProp,
  initialFilter = 'ALL',
  initialExpandedId = null,
  initialConfirmEditId = null,
}: RecentSalesPanelProps) {
  const liveSales = useLive(
    () =>
      salesProp
        ? Promise.resolve(salesProp)
        : db.sales.orderBy('timestamp').reverse().filter((s) => !s.voided).limit(RECENT_SALES_LIMIT).toArray(),
    [salesProp],
  );
  const [filter, setFilter] = useState<RecentSalesFilter>(initialFilter);
  const [expandedKey, setExpandedKey] = useState<string | null>(
    initialExpandedId != null ? String(initialExpandedId) : null,
  );
  const [confirmEditKey, setConfirmEditKey] = useState<string | null>(
    initialConfirmEditId != null ? String(initialConfirmEditId) : null,
  );
  const [pendingPinEdit, setPendingPinEdit] = useState<Sale | null>(null);

  const activeSales = salesProp ?? liveSales ?? [];
  const header = summarizeRecentSalesHeader(activeSales, filter);
  const visibleSales = filterRecentSales(activeSales, filter);
  const hideTotals = role === 'CASHIER' || role === 'WAITER';
  const canEdit = Boolean(onEdit) && (role === 'OWNER' || role === 'MANAGER');

  function triggerEdit(sale: Sale) {
    if (!onEdit) return;
    if (role === 'OWNER') void onEdit(sale);
    else setPendingPinEdit(sale);
  }

  function handleEditClick(sale: Sale, key: string) {
    if (hasCartItems) setConfirmEditKey(key);
    else triggerEdit(sale);
  }

  return (
    <>
      <section
        aria-label="Recent Sales"
        className="bg-white p-4 rounded-2xl border border-[#e0edff] space-y-3"
      >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <h3 className="font-display text-sm font-medium text-[#273238] flex items-center gap-1.5">
            <ReceiptText className="w-4 h-4 text-[#2941e0]" aria-hidden />
            Recent Sales
          </h3>
          {header.totalCount > 0 && (
            <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-[#eff6ff] text-[#2941e0] text-[11px] font-semibold tabular-nums">
              {header.totalCount} latest
            </span>
          )}
          {!hideTotals && header.visibleCount > 0 && (
            <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-semibold tabular-nums">
              {formatAmount(header.visibleNetRevenue)}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onManage}
          className="text-xs text-[#2941e0] bg-[#eff6ff] hover:bg-[#e0edff] px-3 min-h-9 rounded-[8px] font-semibold transition"
        >
          Manage
        </button>
      </div>

      {header.totalCount > 0 && (
        <div
          role="group"
          aria-label="Filter recent sales by order type"
          className="flex flex-wrap items-center gap-1.5"
        >
          {FILTER_OPTIONS.map((opt) => {
            const count = header.countsByType[opt.key];
            const active = filter === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(opt.key)}
                className={`px-2.5 min-h-8 rounded-full text-[11px] font-semibold border transition ${
                  active
                    ? 'bg-[#2941e0] text-white border-[#2941e0]'
                    : 'bg-[#f8fafd] text-[#273238] border-[#d4d4d8] hover:bg-[#eff6ff]'
                }`}
              >
                {opt.label} ({count})
              </button>
            );
          })}
        </div>
      )}

      {header.totalCount === 0 ? (
        <p className="text-xs text-[#616f75] py-5 text-center border border-dashed border-[#e0edff] rounded-xl">
          No sales recorded yet.
        </p>
      ) : visibleSales.length === 0 ? (
        <div className="py-5 text-center border border-dashed border-[#e0edff] rounded-xl space-y-2">
          <p className="text-xs text-[#526066]">
            No {FILTER_OPTIONS.find((f) => f.key === filter)?.label} orders in the latest{' '}
            {header.totalCount} sales.
          </p>
          <button
            type="button"
            onClick={() => setFilter('ALL')}
            className="text-xs font-semibold text-[#2941e0] bg-[#eff6ff] hover:bg-[#e0edff] px-3 min-h-8 rounded-[8px] transition"
          >
            Show All
          </button>
        </div>
      ) : (
        <ul className="space-y-2.5 max-h-[540px] overflow-y-auto custom-scrollbar pr-1">
          {visibleSales.map((sale) => {
            const summary = buildRecentSaleSummary(sale, role);
            const isExpanded = expandedKey === summary.key;
            const detailsId = `recent-sale-details-${summary.key}`;

            return (
              <li
                key={summary.key}
                className={`rounded-xl border transition overflow-hidden ${
                  isExpanded
                    ? 'border-[#2941e0]/50 bg-[#eff6ff]/30 shadow-xs'
                    : 'border-[#e0edff] bg-[#f8fafd]'
                }`}
              >
                <div className="p-3 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                      <span className="font-semibold text-xs text-[#000000] tabular-nums">
                        #{summary.orderNumber}
                      </span>
                      <span className="text-[11px] text-[#526066] tabular-nums">
                        {summary.dateLabel ? `${summary.dateLabel} · ${summary.timeLabel}` : summary.timeLabel}
                      </span>
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[11px] font-semibold ${orderTypeBadgeClass(summary.orderType)}`}
                      >
                        {summary.orderTypeLabel}
                      </span>
                      {summary.isWebsiteOrder && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#eff6ff] text-[#2941e0] border border-[#c7d9ff] text-[11px] font-semibold">
                          <Globe className="w-3 h-3" aria-hidden /> Website
                        </span>
                      )}
                      {summary.deliveryStatusLabel && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-[#f3f0ff] text-[#5b3ee0] text-[11px] font-semibold">
                          {summary.deliveryStatusLabel}
                        </span>
                      )}
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-white border border-[#d4d4d8] text-[#273238] text-[11px] font-medium">
                        {summary.paymentLabel}
                      </span>
                      {summary.hasDiscount && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-semibold tabular-nums">
                          {hideTotals ? 'Discounted' : `Disc -${formatAmount(summary.totalDiscount)}`}
                        </span>
                      )}
                      {summary.refundStatus && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-red-50 text-red-700 border border-red-200 text-[11px] font-semibold tabular-nums">
                          {summary.refundStatus === 'FULL'
                            ? 'Refunded'
                            : hideTotals
                              ? 'Partial Refund'
                              : `Partial Refund -${formatAmount(summary.refundedAmount)}`}
                        </span>
                      )}
                      {summary.priceVariance && !hideTotals && (
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[11px] font-semibold tabular-nums ${
                            summary.priceVariance.net >= 0
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                              : 'bg-amber-50 text-amber-800 border-amber-200'
                          }`}
                        >
                          Price {summary.priceVariance.net >= 0 ? '+' : '-'}
                          {formatAmount(Math.abs(summary.priceVariance.net))}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      {!hideTotals ? (
                        <div className="flex items-baseline gap-1.5 mr-0.5 tabular-nums">
                          {summary.refundedAmount > 0 && (
                            <span className="text-[11px] text-[#616f75] line-through">
                              {formatAmount(summary.total)}
                            </span>
                          )}
                          <span className="font-bold text-sm text-[#000000]">
                            {formatAmount(summary.netTotal)}
                          </span>
                        </div>
                      ) : (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-white border border-[#d4d4d8] text-[11px] font-semibold text-[#526066] tabular-nums">
                          {summary.totalQty} {summary.totalQty === 1 ? 'item' : 'items'}
                        </span>
                      )}

                      <button
                        type="button"
                        onClick={() => onShare(sale)}
                        title={
                          summary.sharePhone
                            ? `Send receipt directly to +${summary.sharePhone} on WhatsApp`
                            : 'Share receipt on WhatsApp'
                        }
                        className="text-[11px] font-semibold px-2 min-h-8 rounded-[6px] border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 inline-flex items-center gap-1 transition"
                      >
                        <Share2 className="w-3 h-3" aria-hidden /> Share
                      </button>
                      <button
                        type="button"
                        onClick={() => onReprint(sale)}
                        className="text-[11px] font-semibold px-2.5 min-h-8 rounded-[6px] border border-[#788991] bg-white hover:bg-[#eff6ff] hover:text-[#2941e0] text-[#273238] inline-flex items-center gap-1 transition"
                      >
                        <Printer className="w-3 h-3" aria-hidden /> Reprint
                      </button>
                      {canEdit && !sale.voided && sale.refundStatus !== 'FULL' && (
                        <button
                          type="button"
                          onClick={() => handleEditClick(sale, summary.key)}
                          title="Re-open into the cart for editing"
                          className="text-[11px] font-semibold px-2.5 min-h-8 rounded-[6px] border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 inline-flex items-center gap-1 transition"
                        >
                          <Pencil className="w-3 h-3" aria-hidden /> Edit
                        </button>
                      )}
                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        aria-controls={detailsId}
                        onClick={() => setExpandedKey((prev) => (prev === summary.key ? null : summary.key))}
                        className={`text-[11px] font-semibold px-2.5 min-h-8 rounded-[6px] border inline-flex items-center gap-1 transition ${
                          isExpanded
                            ? 'bg-[#2941e0] text-white border-[#2941e0]'
                            : 'bg-white text-[#273238] border-[#788991] hover:bg-[#eff6ff] hover:text-[#2941e0]'
                        }`}
                      >
                        {isExpanded ? 'Hide' : 'Details'}
                        {isExpanded ? (
                          <ChevronUp className="w-3.5 h-3.5" aria-hidden />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" aria-hidden />
                        )}
                      </button>
                    </div>
                  </div>

                  <p className="text-xs font-medium text-[#273238] leading-snug">
                    {summary.itemsPreview}
                    <span className="text-[#526066] font-normal">
                      {' '}
                      · {summary.totalQty} {summary.totalQty === 1 ? 'item' : 'items'}
                    </span>
                  </p>

                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-[#526066]">
                    <span className="inline-flex items-center gap-1 min-w-0">
                      <User className="w-3 h-3 shrink-0" aria-hidden />
                      <span className="truncate">{customerSummaryText(summary)}</span>
                    </span>
                    <span className="shrink-0">By: {summary.staffName}</span>
                  </div>
                </div>

                {canEdit && confirmEditKey === summary.key && !sale.voided && sale.refundStatus !== 'FULL' && (
                  <div className="flex flex-wrap items-center justify-end gap-2 px-3 py-2 border-t border-amber-200 bg-amber-50/70">
                    <span className="text-xs font-semibold text-[#273238] mr-auto">
                      Your cart is not empty. Overwrite it with Order #{summary.orderNumber}?
                    </span>
                    <button
                      type="button"
                      onClick={() => setConfirmEditKey(null)}
                      className="text-[11px] font-semibold px-2.5 min-h-8 rounded-[6px] border border-[#788991] bg-white hover:bg-[#eff6ff] text-[#273238] transition"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmEditKey(null);
                        triggerEdit(sale);
                      }}
                      className="text-[11px] font-semibold px-3 min-h-8 rounded-[6px] bg-amber-700 hover:bg-amber-800 text-white transition"
                    >
                      Overwrite &amp; Edit
                    </button>
                  </div>
                )}

                {isExpanded && (
                  <div id={detailsId}>
                    <SaleDetailsBreakdown summary={summary} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      </section>

      {pendingPinEdit && onEdit && (
        <OwnerPinModal
          action="Re-opening a completed sale for editing needs owner authorization."
          onClose={() => setPendingPinEdit(null)}
          onAuthorized={() => {
            const target = pendingPinEdit;
            setPendingPinEdit(null);
            void onEdit(target);
          }}
        />
      )}
    </>
  );
}
