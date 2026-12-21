import { useState } from 'react';
import { AlertTriangle, ChevronLeft, Download, Pencil, Printer, RefreshCw, Share2, Trash2, Users } from 'lucide-react';
import { formatWeightShort } from '../lib/cart';
import { computeCategoryBreakdown } from '../lib/categoryAnalytics';
import { buildShiftCustomers } from '../lib/customers';
import type { ShiftCustomerRow } from '../lib/customers';
import { datedFilename, downloadCsv } from '../lib/export';
import { formatAmount } from '../lib/format';
import { getSaleOrderNumber } from '../lib/orderSearch';
import { summarizeSalesPriceOverrides } from '../lib/priceOverride';
import { getSaleSharePhone, printReceipt } from '../lib/receipt';
import { InvoiceShareModal } from './InvoiceShareModal';
import { canManageClosedShifts, computeDrawerVariance } from '../lib/shift';
import type { ClosedShiftRecord } from '../lib/shift';
import { isSyncEnabled, syncFullHistory } from '../lib/sync';
import type { Category, MenuItem, Sale, UserRole } from '../lib/db/types';

export function ClosedShiftDetailView({
  shift,
  shiftOrders,
  menu,
  categories,
  username,
  role,
  isDuplicate = false,
  onBack,
  onEdit,
  onDelete,
  notify,
}: {
  shift: ClosedShiftRecord;
  shiftOrders: Sale[];
  menu: MenuItem[];
  categories: Category[];
  username: string;
  role?: UserRole;
  isDuplicate?: boolean;
  onBack: () => void;
  onEdit?: (shift: ClosedShiftRecord) => void;
  onDelete?: (shiftId: string) => Promise<void>;
  notify: (message: string) => void;
}) {
  const [tab, setTab] = useState<'summary' | 'orders' | 'customers'>('summary');
  const [shareFor, setShareFor] = useState<Sale | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [syncingMissing, setSyncingMissing] = useState(false);
  const canManage = canManageClosedShifts(role);
  const cloudEnabled = isSyncEnabled();
  const hasMissingOrders = shiftOrders.length < shift.orderCount && cloudEnabled;
  const customers: ShiftCustomerRow[] = buildShiftCustomers(shiftOrders);

  const displayCustomersCount = shiftOrders.length > 0 ? customers.length : (shift.uniqueCustomerCount ?? 0);
  const displayOrdersCount = shiftOrders.length || shift.orderCount;
  const displayDineIn =
    shift.dineIn ??
    shiftOrders
      .filter((s) => s.orderType === 'DINE_IN')
      .reduce((sum, s) => sum + Math.max(0, (Number(s.total) || 0) - (Number(s.refundedAmount) || 0)), 0);
  const displayTakeaway =
    shift.takeaway ??
    shiftOrders
      .filter((s) => s.orderType === 'TAKEAWAY')
      .reduce((sum, s) => sum + Math.max(0, (Number(s.total) || 0) - (Number(s.refundedAmount) || 0)), 0);
  const displayDelivery =
    shift.delivery ??
    shiftOrders
      .filter((s) => s.orderType === 'DELIVERY')
      .reduce((sum, s) => sum + Math.max(0, (Number(s.total) || 0) - (Number(s.refundedAmount) || 0)), 0);
  const displayDiscounts =
    shift.totalDiscounts ??
    shiftOrders.reduce((sum, s) => sum + (Number(s.discountAmount) || 0), 0);
  const displayCategorySales = shift.categorySales ?? computeCategoryBreakdown(shiftOrders, menu, categories);
  const displayPriceOverrides = shift.priceOverrides ?? summarizeSalesPriceOverrides(shiftOrders);
  const varianceInfo = computeDrawerVariance(shift.expectedDrawerCash, shift.countedCash);

  async function handleSyncMissingOrders() {
    if (syncingMissing) return;
    setSyncingMissing(true);
    try {
      const res = await syncFullHistory();
      notify(
        res.ok
          ? `History synced (${res.salesPulled} orders updated).`
          : 'Could not sync order history. Check your connection or quota.',
      );
    } finally {
      setSyncingMissing(false);
    }
  }

  function exportShiftCsv() {
    const rows: (string | number)[][] = [
      ['SHIFT_SUMMARY', shift.id, new Date(shift.startedAt).toLocaleString(), new Date(shift.closedAt).toLocaleString(),
        shift.closedBy, displayOrdersCount, displayCustomersCount, shift.totalSales.toFixed(2),
        shift.openingCash.toFixed(2), shift.expectedDrawerCash.toFixed(2), shift.countedCash.toFixed(2),
        varianceInfo.variance.toFixed(2), shift.netCash.toFixed(2), shift.cardCollected.toFixed(2),
        shift.onlineCollected.toFixed(2), displayDiscounts.toFixed(2),
        shift.consumedCost !== undefined ? shift.consumedCost.toFixed(2) : '',
        shift.shiftExpenses !== undefined ? shift.shiftExpenses.toFixed(2) : '',
        shift.netProfit !== undefined ? shift.netProfit.toFixed(2) : '',
      ],
    ];
    for (const sale of shiftOrders) {
      const custName = sale.deliveryInfo?.name || sale.customer?.name || '';
      const custPhone = sale.deliveryInfo?.phone || sale.customer?.phone || '';
      rows.push([
        'ORDER',
        getSaleOrderNumber(sale) || sale.id || '',
        new Date(sale.timestamp).toLocaleString(),
        '',
        sale.serverUser || '',
        sale.orderType,
        custPhone ? `${custName || 'Customer'} (${custPhone})` : custName,
        (Number(sale.total) || 0).toFixed(2),
        '', '', '', '', '', '', '',
        (Number(sale.discountAmount) || 0).toFixed(2),
        (sale.items || []).map((i) => (i.weightKg ? `${formatWeightShort(i.weightKg)} ${i.name}` : `${i.name} x${i.qty}`)).join('; '),
        sale.refundStatus ? `Refunded ${Number(sale.refundedAmount || 0).toFixed(2)}` : '',
        (sale.payments || []).map((p) => `${p.method}: ${Number(p.amount).toFixed(2)}`).join('; '),
      ]);
    }
    downloadCsv(
      datedFilename(`Shift_${shift.id}`),
      [
        'Record Type', 'Shift / Order ID', 'Start / Order Date', 'Closed At', 'Staff',
        'Orders / Order Type', 'Unique Customers / Customer', 'Total Sales (Rs)',
        'Opening Cash', 'Expected Drawer', 'Counted Cash', 'Variance', 'Net Cash',
        'Card Collected', 'Online Collected', 'Discounts (Rs)', 'COGS / Items',
        'Expenses / Refund Note', 'Net Profit / Payments',
      ],
      rows,
    );
    notify(`Exported shift ${shift.id} (${shiftOrders.length} orders).`);
  }

  async function handlePrint(sale: Sale) {
    try {
      const how = await printReceipt(sale);
      notify(how === 'browser' ? `Printing Order #${sale.id} from browser.` : `Reprinted Order #${sale.id}.`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Print failed.');
    }
  }

  function handleShare(sale: Sale) {
    setShareFor(sale);
  }

  return (
    <div className="space-y-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#e0edff]">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1 px-3 min-h-9 rounded-[8px] border border-[#788991] bg-white hover:bg-[#eff6ff] text-xs font-semibold text-[#273238] transition"
        >
          <ChevronLeft className="w-3.5 h-3.5" aria-hidden /> Back to Shift Summary
        </button>
        <div className="flex flex-wrap items-center gap-1.5">
          {canManage && onEdit && (
            <button
              type="button"
              onClick={() => onEdit(shift)}
              className="inline-flex items-center gap-1 px-2.5 min-h-9 rounded-[8px] border border-[#2941e0] bg-[#eff6ff] hover:bg-[#dbeafe] text-xs font-semibold text-[#2941e0] transition"
            >
              <Pencil className="w-3.5 h-3.5" aria-hidden /> Edit Shift
            </button>
          )}
          {canManage && onDelete && (
            <button
              type="button"
              disabled={deleting}
              onClick={() => setConfirmingDelete(true)}
              className="inline-flex items-center gap-1 px-2.5 min-h-9 rounded-[8px] border border-red-200 bg-red-50 hover:bg-red-100 text-xs font-semibold text-red-700 disabled:opacity-50 transition"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden /> Delete Shift
            </button>
          )}
          <button
            type="button"
            onClick={exportShiftCsv}
            className="inline-flex items-center gap-1.5 px-3 min-h-9 rounded-[8px] bg-[#2941e0] hover:bg-[#1f35c4] text-white text-xs font-semibold transition"
          >
            <Download className="w-3.5 h-3.5" aria-hidden /> Export Shift CSV
          </button>
        </div>
      </div>

      {isDuplicate && (
        <div
          role="alert"
          className="p-2.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs flex items-center gap-2 font-medium"
        >
          <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" aria-hidden />
          <span>Possible duplicate shift detected. Review its totals before deleting — orders and customers stay saved permanently.</span>
        </div>
      )}

      {canManage && onDelete && confirmingDelete && (
        <div
          role="alert"
          className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs space-y-2"
        >
          <p className="font-semibold text-red-900">
            Delete this archived shift entry? All orders &amp; customers stay permanently saved and will not be deleted.
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={deleting}
              onClick={() => setConfirmingDelete(false)}
              className="px-3 h-8 rounded-[8px] border border-[#788991] bg-white hover:bg-[#eff6ff] text-[#273238] font-semibold"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={deleting}
              onClick={async () => {
                setDeleting(true);
                try {
                  await onDelete(shift.id);
                } finally {
                  setDeleting(false);
                }
              }}
              className="px-3 h-8 rounded-[8px] bg-red-600 hover:bg-red-700 text-white font-semibold disabled:opacity-50"
            >
              {deleting ? 'Deleting…' : 'Confirm Delete'}
            </button>
          </div>
        </div>
      )}

      <div className="p-3 rounded-2xl bg-[#f8fafd] border border-[#e0edff] text-xs text-[#526066] space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-bold text-[#000000]">
            Closed by {shift.closedBy} {shift.role ? `(${shift.role})` : ''}
          </span>
          <span
            className={`px-2.5 py-0.5 rounded-[88px] text-[11px] font-bold border tabular-nums ${
              varianceInfo.status === 'EXACT'
                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                : varianceInfo.status === 'OVER'
                  ? 'bg-[#eff6ff] text-[#2941e0] border-[#e0edff]'
                  : 'bg-red-50 text-red-700 border-red-200'
            }`}
          >
            {varianceInfo.status === 'EXACT'
              ? 'Exact Drawer Match'
              : varianceInfo.status === 'OVER'
                ? `+${formatAmount(varianceInfo.variance)} Over`
                : `-${formatAmount(Math.abs(varianceInfo.variance))} Short`}
          </span>
        </div>
        <p className="tabular-nums">
          {new Date(shift.startedAt).toLocaleString()} → {new Date(shift.closedAt).toLocaleString()}
          {shift.openedBy ? ` · Opened by ${shift.openedBy}` : ''}
        </p>
        {shift.editedBy && (
          <p className="text-[11px] text-[#526066]">
            Edited by <strong className="text-[#273238]">{shift.editedBy}</strong>
            {shift.updatedAt ? ` · ${new Date(shift.updatedAt).toLocaleString()}` : ''}
          </p>
        )}
        {shift.note && <p className="italic text-[#273238]">Note: {shift.note}</p>}
      </div>

      {hasMissingOrders && (
        <div className="p-2.5 rounded-xl bg-[#eff6ff] border border-[#c7d9ff] flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-[#273238] font-medium tabular-nums">
            Showing {shiftOrders.length} of {shift.orderCount} archived orders stored on cloud.
          </span>
          <button
            type="button"
            disabled={syncingMissing}
            onClick={() => void handleSyncMissingOrders()}
            className="inline-flex items-center gap-1.5 px-3 min-h-8 rounded-[8px] bg-[#2941e0] hover:bg-[#1f35c4] text-white font-semibold disabled:opacity-50 transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncingMissing ? 'animate-spin' : ''}`} aria-hidden />
            {syncingMissing ? 'Syncing…' : 'Sync missing orders'}
          </button>
        </div>
      )}

      <div role="group" aria-label="Shift detail view sections" className="grid grid-cols-3 gap-1.5 bg-[#eff6ff] p-1 rounded-[10px] border border-[#e0edff]">
        {([
          { id: 'summary', label: 'Summary' },
          { id: 'orders', label: `Orders (${shiftOrders.length})` },
          { id: 'customers', label: `Customers (${customers.length})` },
        ] as const).map((item) => (
          <button
            key={item.id}
            type="button"
            aria-pressed={tab === item.id}
            onClick={() => setTab(item.id)}
            className={`py-2 px-2 rounded-[8px] text-xs font-semibold transition tabular-nums ${
              tab === item.id ? 'bg-[#2941e0] text-white' : 'text-[#273238] hover:bg-white'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'summary' && (
        <div className="space-y-3">
          <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-center">
            <p className="text-xs font-semibold text-emerald-800 uppercase tracking-wide">Shift Sales Revenue</p>
            <p className="font-display text-2xl font-bold text-emerald-900 tabular-nums mt-0.5">
              {formatAmount(shift.totalSales)}
            </p>
            <p className="text-xs text-emerald-800 mt-0.5 tabular-nums">
              {displayOrdersCount} {displayOrdersCount === 1 ? 'order' : 'orders'} · {displayCustomersCount}{' '}
              {displayCustomersCount === 1 ? 'customer' : 'customers'}
            </p>
          </div>

          <div className="grid grid-cols-3 gap-2 text-center">
            <MiniTile label="Net Cash" value={shift.netCash} tone="bg-emerald-50 border-emerald-200 text-emerald-900" />
            <MiniTile label="Card" value={shift.cardCollected} tone="bg-[#eff6ff] border-[#e0edff] text-[#2941e0]" />
            <MiniTile label="Online" value={shift.onlineCollected} tone="bg-amber-50 border-amber-200 text-amber-900" />
          </div>

          <div className="grid grid-cols-3 gap-2 text-center">
            <MiniTile label="Dine In" value={displayDineIn} tone="bg-[#eff6ff] border-[#e0edff] text-[#2941e0]" />
            <MiniTile label="Takeaway" value={displayTakeaway} tone="bg-amber-50 border-amber-200 text-amber-900" />
            <MiniTile label="Delivery" value={displayDelivery} tone="bg-[#f8fafd] border-[#e0edff] text-[#273238]" />
          </div>

          <div className="p-3 rounded-xl bg-[#f8fafd] border border-[#e0edff] text-xs space-y-1 text-[#526066] tabular-nums">
            <DetailRow label="Opening cash" value={formatAmount(shift.openingCash)} />
            <DetailRow label="Expected drawer cash" value={formatAmount(shift.expectedDrawerCash)} />
            <DetailRow label="Counted cash" value={formatAmount(shift.countedCash)} />
            <DetailRow label="Discounts given" value={`-${formatAmount(displayDiscounts)}`} />
            {(displayPriceOverrides.profit > 0 || displayPriceOverrides.loss > 0) && (
              <DetailRow
                label="Instant Price Net (Profit / Loss)"
                value={`${displayPriceOverrides.net >= 0 ? '+' : ''}${formatAmount(displayPriceOverrides.net)} (+${formatAmount(displayPriceOverrides.profit)} / -${formatAmount(displayPriceOverrides.loss)})`}
              />
            )}
            {shift.consumedCost !== undefined && (
              <DetailRow label="Ingredient cost (COGS)" value={formatAmount(shift.consumedCost)} />
            )}
            {shift.shiftExpenses !== undefined && (
              <DetailRow label="Approved expenses" value={`-${formatAmount(shift.shiftExpenses)}`} />
            )}
            {shift.netProfit !== undefined && (
              <DetailRow
                label="Net shift profit / (loss)"
                value={formatAmount(shift.netProfit)}
                strong
              />
            )}
          </div>

          {displayCategorySales.length > 0 && (
            <div className="p-3 rounded-xl bg-white border border-[#e0edff] space-y-1.5 text-xs">
              <p className="font-bold text-[#273238] uppercase tracking-wide text-[11px]">Sales by Food Category</p>
              {displayCategorySales.map((cat) => (
                <div key={cat.categoryId} className="flex justify-between items-center gap-2 tabular-nums">
                  <span className="text-[#273238] truncate">
                    {cat.categoryName} ({cat.unitsSold} sold)
                  </span>
                  <strong className="text-[#2941e0] shrink-0">
                    {formatAmount(cat.netRevenue)} ({cat.sharePercent}%)
                  </strong>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'orders' && (
        <div className="space-y-2 max-h-[50vh] overflow-y-auto custom-scrollbar pr-1">
          {shiftOrders.length === 0 ? (
            <div className="text-xs text-[#616f75] text-center py-8 space-y-2">
              <p>No saved orders found for this shift.</p>
              {cloudEnabled && shift.orderCount > 0 && (
                <button
                  type="button"
                  disabled={syncingMissing}
                  onClick={() => void handleSyncMissingOrders()}
                  className="inline-flex items-center gap-1.5 px-3 min-h-8 rounded-[8px] bg-[#2941e0] hover:bg-[#1f35c4] text-white font-semibold disabled:opacity-50 transition"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncingMissing ? 'animate-spin' : ''}`} aria-hidden />
                  {syncingMissing ? 'Syncing…' : 'Sync missing orders'}
                </button>
              )}
            </div>
          ) : (
            shiftOrders.map((sale) => {
              const custName = sale.deliveryInfo?.name || sale.customer?.name || '';
              const custPhone = sale.deliveryInfo?.phone || sale.customer?.phone || '';
              const sharePhone = getSaleSharePhone(sale);
              return (
                <article key={sale.id} className="p-3 bg-[#f8fafd] border border-[#e0edff] rounded-xl space-y-1.5 text-xs">
                  <div className="flex justify-between items-start gap-2">
                    <div className="min-w-0">
                      <p className="font-bold text-[#000000] tabular-nums">
                        Order #{getSaleOrderNumber(sale) || sale.id} · {sale.orderType.replace('_', ' ')}
                        {sale.tableNumber ? ` (${sale.tableNumber})` : ''}
                      </p>
                      <p className="text-[#526066]">
                        By {sale.serverUser || 'Staff'} · {new Date(sale.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </p>
                      {(custName || custPhone) && (
                        <p className="font-medium text-[#2941e0] tabular-nums">
                          {[custName, custPhone].filter(Boolean).join(' · ')}
                        </p>
                      )}
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-bold text-sm text-[#000000] tabular-nums">{formatAmount(sale.total)}</p>
                      {sale.refundStatus && (
                        <span className="text-[11px] font-semibold text-amber-900">
                          Refunded {formatAmount(sale.refundedAmount ?? 0)}
                        </span>
                      )}
                    </div>
                  </div>
                  <p className="text-[#526066] truncate">
                    {(sale.items || []).map((i) => (i.weightKg ? `${formatWeightShort(i.weightKg)} ${i.name}` : `${i.name} ×${i.qty}`)).join(', ')}
                  </p>
                  <div className="flex items-center justify-end gap-1.5 pt-1 border-t border-[#e0edff]">
                    <button
                      type="button"
                      onClick={() => void handlePrint(sale)}
                      className="inline-flex items-center gap-1 px-2.5 min-h-8 rounded-[8px] border border-[#788991] bg-white hover:bg-[#eff6ff] text-[#273238] font-semibold"
                    >
                      <Printer className="w-3 h-3" aria-hidden /> Reprint
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleShare(sale)}
                      title={sharePhone ? `WhatsApp +${sharePhone}` : 'Share bill on WhatsApp'}
                      className="inline-flex items-center gap-1 px-2.5 min-h-8 rounded-[8px] border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 font-semibold"
                    >
                      <Share2 className="w-3 h-3" aria-hidden /> Share
                    </button>
                  </div>
                </article>
              );
            })
          )}
        </div>
      )}

      {tab === 'customers' && (
        <div className="space-y-2 max-h-[50vh] overflow-y-auto custom-scrollbar pr-1">
          {customers.length === 0 ? (
            <p className="text-xs text-[#616f75] text-center py-8 flex flex-col items-center gap-1.5">
              <Users className="w-5 h-5 text-[#526066]" aria-hidden />
              <span>No customer names or phone numbers were recorded on orders in this shift.</span>
            </p>
          ) : (
            customers.map((c) => (
              <div key={c.key} className="p-3 bg-[#f8fafd] border border-[#e0edff] rounded-xl flex justify-between items-center gap-2 text-xs">
                <div className="min-w-0">
                  <p className="font-bold text-[#000000] truncate">{c.name || 'Customer'}</p>
                  <p className="text-[#526066] tabular-nums">
                    {c.phone || 'Phone not recorded'}
                    {c.address ? ` · ${c.address}` : ''}
                  </p>
                </div>
                <div className="text-right shrink-0 tabular-nums">
                  <p className="font-bold text-[#2941e0]">{formatAmount(c.totalSpent)}</p>
                  <p className="text-[#526066]">{c.orderCount} {c.orderCount === 1 ? 'order' : 'orders'}</p>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {shareFor && (
        <InvoiceShareModal
          sale={shareFor}
          username={username}
          notify={notify}
          onClose={() => setShareFor(null)}
        />
      )}
    </div>
  );
}

function DetailRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-2 ${strong ? 'font-bold text-[#000000] pt-1 border-t border-[#e0edff]' : ''}`}>
      <span>{label}:</span>
      <strong className="text-[#000000]">{value}</strong>
    </div>
  );
}

function MiniTile({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className={`border rounded-[10px] p-2.5 ${tone}`}>
      <span className="block text-[11px] text-[#526066]">{label}</span>
      <strong className="tabular-nums text-xs sm:text-sm font-bold">{formatAmount(value)}</strong>
    </div>
  );
}
