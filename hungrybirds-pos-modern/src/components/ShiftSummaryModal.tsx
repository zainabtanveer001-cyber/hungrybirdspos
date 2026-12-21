import { useEffect, useState } from 'react';
import { AlertTriangle, ChevronRight, Pencil, RefreshCw, Search, Trash2 } from 'lucide-react';
import { db } from '../lib/db';
import {
  buildShiftReport,
  canManageClosedShifts,
  closeShift,
  computeDrawerVariance,
  deleteClosedShift,
  findDuplicateClosedShiftIds,
  getClosedShiftReports,
  getSalesForShift,
  ShiftAlreadyClosedError,
  updateClosedShift,
} from '../lib/shift';
import type { ClosedShiftRecord, UpdateClosedShiftInput } from '../lib/shift';
import { isSyncEnabled, syncShiftState } from '../lib/sync';
import { formatStockQty } from '../lib/inventory';
import { useLive } from '../lib/useLive';
import { formatAmount } from '../lib/format';
import { ClosedShiftDetailView } from './ClosedShiftDetailView';
import { ClosedShiftEditForm } from './ClosedShiftEditForm';
import { Modal } from './Modal';
import type { UserRole } from '../lib/db/types';

export function ShiftSummaryModal({
  username,
  role,
  onClose,
  notify,
  onClosed,
}: {
  username: string;
  role?: UserRole;
  onClose: () => void;
  notify: (message: string) => void;
  onClosed: () => void;
}) {
  const report = useLive(() => buildShiftReport(), []) ?? null;
  const closedReports = useLive(() => getClosedShiftReports(), []) ?? [];
  const allSales = useLive(() => db.sales.toArray(), []) ?? [];
  const menu = useLive(() => db.menu.toArray(), []) ?? [];
  const categories = useLive(() => db.categories.toArray(), []) ?? [];
  const [fallbackTime] = useState(() => Date.now());
  const [confirmingClose, setConfirmingClose] = useState(false);
  const [countedInput, setCountedInput] = useState('');
  const [closeNote, setCloseNote] = useState('');
  const [closing, setClosing] = useState(false);
  const [selectedShift, setSelectedShift] = useState<ClosedShiftRecord | null>(null);
  const [editingShift, setEditingShift] = useState<ClosedShiftRecord | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [shiftSearch, setShiftSearch] = useState('');
  const [syncingShift, setSyncingShift] = useState(false);
  const cloudEnabled = isSyncEnabled();

  async function refreshShiftData(manual = false) {
    if (!isSyncEnabled()) return;
    setSyncingShift(true);
    try {
      const res = await syncShiftState();
      if (manual) {
        notify(res.synced ? 'Shift summary synced from cloud.' : res.error || 'Could not sync latest shift data.');
      }
    } finally {
      setSyncingShift(false);
    }
  }

  useEffect(() => {
    void refreshShiftData(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const canInspectHistory = !role || role === 'OWNER' || role === 'MANAGER';
  const canManageArchive = canManageClosedShifts(role);
  const duplicateMap = findDuplicateClosedShiftIds(closedReports);
  const totalArchivedSales = Math.round(
    closedReports.reduce((sum, entry) => sum + (Number(entry.totalSales) || 0), 0) * 100,
  ) / 100;
  const totalArchivedOrders = closedReports.reduce((sum, entry) => sum + (Number(entry.orderCount) || 0), 0);
  const shiftQuery = shiftSearch.trim().toLowerCase();
  const filteredClosedReports = closedReports.filter((entry) => {
    if (!shiftQuery) return true;
    const label = `${entry.closedBy} ${entry.role || ''} ${entry.note || ''} ${new Date(entry.startedAt).toLocaleString()} ${new Date(entry.closedAt).toLocaleString()}`.toLowerCase();
    return label.includes(shiftQuery);
  });

  async function handleSaveShiftEdit(patch: UpdateClosedShiftInput) {
    if (!editingShift) return;
    setSavingEdit(true);
    try {
      const updated = await updateClosedShift(editingShift.id, patch, username, role);
      if (selectedShift?.id === updated.id) setSelectedShift(updated);
      setEditingShift(null);
      notify('Shift updated & synced.');
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleDeleteShift(shiftId: string) {
    setDeletingId(shiftId);
    try {
      await deleteClosedShift(shiftId, username, role);
      if (selectedShift?.id === shiftId) setSelectedShift(null);
      if (editingShift?.id === shiftId) setEditingShift(null);
      setConfirmDeleteId(null);
      notify('Archived shift removed & synced. Orders and customers remain permanently saved.');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to delete shift.');
    } finally {
      setDeletingId(null);
    }
  }

  async function handleConfirmClose() {
    setClosing(true);
    try {
      const hasCount = countedInput.trim() !== '' && Number.isFinite(Number(countedInput)) && Number(countedInput) >= 0;
      const blindInput =
        hasCount || closeNote.trim()
          ? {
              countedCash: hasCount ? Number(countedInput) : (report?.expectedDrawerCash ?? 0),
              note: closeNote.trim() || undefined,
            }
          : undefined;
      const closed = await closeShift(username, blindInput, role, {
        expectedShiftStart: report?.startedAt,
      });
      notify(
        closed.syncedToCloud !== false
          ? 'Shift closed & synced. Set opening cash for the new shift.'
          : 'Shift closed locally (offline). Will sync to other devices once online.',
      );
      onClose();
      onClosed();
    } catch (err) {
      if (err instanceof ShiftAlreadyClosedError) {
        setConfirmingClose(false);
        notify(err.message);
      } else {
        notify(err instanceof Error ? err.message : 'Failed to close shift.');
      }
    } finally {
      setClosing(false);
    }
  }

  return (
    <Modal
      title={
        editingShift && canManageArchive
          ? 'Edit Archived Shift'
          : selectedShift && canInspectHistory
            ? 'Archived Shift Details'
            : 'Shift Summary'
      }
      onClose={onClose}
      wide
      closeDisabled={closing || savingEdit || Boolean(deletingId)}
      footer={
        (editingShift && canManageArchive) || (selectedShift && canInspectHistory) ? undefined : confirmingClose ? (
          <div className="space-y-2.5">
            <p className="text-xs font-medium text-[#273238]">
              End the current shift? Active-shift ingredient costs will lock permanently and opening cash will reset.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label htmlFor="ownerCloseCounted" className="block text-[11px] font-semibold text-[#273238] mb-1">
                  Counted drawer cash (optional)
                </label>
                <input
                  id="ownerCloseCounted"
                  type="number"
                  min={0}
                  step="any"
                  disabled={closing}
                  value={countedInput}
                  placeholder={`Default: ${Math.round(report?.expectedDrawerCash ?? 0)}`}
                  onChange={(e) => setCountedInput(e.target.value)}
                  className="w-full px-2.5 h-9 text-xs font-semibold border border-[#788991] rounded-[8px] bg-white text-[#000000] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#2941e0]"
                />
              </div>
              <div>
                <label htmlFor="ownerCloseNote" className="block text-[11px] font-semibold text-[#273238] mb-1">
                  Closing note (optional)
                </label>
                <input
                  id="ownerCloseNote"
                  type="text"
                  disabled={closing}
                  value={closeNote}
                  placeholder="Handover note…"
                  onChange={(e) => setCloseNote(e.target.value)}
                  className="w-full px-2.5 h-9 text-xs border border-[#788991] rounded-[8px] bg-white text-[#000000] focus:outline-none focus:ring-2 focus:ring-[#2941e0]"
                />
              </div>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={closing}
                onClick={() => setConfirmingClose(false)}
                className="flex-1 h-10 rounded-[8px] border border-[#788991] bg-white text-[#000000] hover:bg-[#eff6ff] text-xs font-semibold transition"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={closing}
                onClick={() => void handleConfirmClose()}
                className="flex-[2] h-10 rounded-[8px] bg-red-600 hover:bg-red-700 text-white text-xs font-semibold disabled:opacity-50 transition"
              >
                {closing ? 'Closing & syncing…' : 'Confirm Close Shift'}
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setConfirmingClose(true)}
            className="w-full h-11 bg-red-600 hover:bg-red-700 text-white text-sm font-semibold rounded-[8px] transition"
          >
            Close Shift &amp; Start New
          </button>
        )
      }
    >
      <div className="space-y-3.5">
        {editingShift && canManageArchive ? (
          <ClosedShiftEditForm
            shift={editingShift}
            allSales={allSales}
            saving={savingEdit}
            onCancel={() => setEditingShift(null)}
            onSave={handleSaveShiftEdit}
          />
        ) : selectedShift && canInspectHistory ? (
          <ClosedShiftDetailView
            shift={selectedShift}
            shiftOrders={getSalesForShift(allSales, selectedShift)}
            menu={menu}
            categories={categories}
            username={username}
            role={role}
            isDuplicate={duplicateMap.has(selectedShift.id)}
            onBack={() => setSelectedShift(null)}
            onEdit={canManageArchive ? (s) => setEditingShift(s) : undefined}
            onDelete={canManageArchive ? handleDeleteShift : undefined}
            notify={notify}
          />
        ) : (
          <>
            <section className="p-3.5 rounded-2xl bg-[#f8fafd] border border-[#e0edff] text-xs text-[#526066] space-y-1">
          <div className="flex items-center justify-between gap-2 pb-1 mb-1 border-b border-[#e0edff]">
            <span className="text-[11px] font-bold uppercase tracking-wide text-[#273238]">Current Shift</span>
            {cloudEnabled && (
              <button
                type="button"
                disabled={syncingShift}
                onClick={() => void refreshShiftData(true)}
                className="inline-flex items-center gap-1 px-2.5 min-h-7 rounded-[8px] border border-[#788991] bg-white hover:bg-[#eff6ff] hover:text-[#2941e0] text-[11px] font-semibold text-[#273238] disabled:opacity-50 transition"
              >
                <RefreshCw className={`w-3 h-3 ${syncingShift ? 'animate-spin' : ''}`} aria-hidden />
                {syncingShift ? 'Syncing…' : 'Refresh'}
              </button>
            )}
          </div>
          <Row label="Opened by" value={report?.openedBy || 'Not recorded'} />
          <Row label="Shift start" value={new Date(report?.startedAt ?? fallbackTime).toLocaleString()} />
          <Row label="Opening cash" value={formatAmount(report?.openingCash ?? 0)} />
          <Row label="Cash from customers" value={formatAmount(report?.cashCollected ?? 0)} />
          <Row label="Change given back" value={`-${formatAmount(report?.changeGiven ?? 0)}`} />
          <Row label="Net cash received" value={formatAmount(report?.netCash ?? 0)} />
          <Row label="Expected drawer cash" value={formatAmount(report?.expectedDrawerCash ?? 0)} strong />
        </section>

        <section className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-center">
          <p className="text-xs font-semibold text-emerald-800 uppercase tracking-wide">Total shift revenue (after discounts)</p>
          <p className="font-display text-2xl font-bold text-emerald-800 tabular-nums mt-0.5">{formatAmount(report?.totalSales ?? 0)}</p>
          <p className="text-xs text-emerald-800 mt-0.5">
            {report?.orderCount ?? 0} {report?.orderCount === 1 ? 'order' : 'orders'} completed
          </p>
        </section>

        <section>
          <Caption>Payment modes collected</Caption>
          <div className="grid grid-cols-3 gap-2 text-center">
            <Tile label="Net Cash" value={report?.netCash ?? 0} tone="bg-emerald-50 border-emerald-200 text-emerald-900" />
            <Tile label="Card" value={report?.cardCollected ?? 0} tone="bg-[#eff6ff] border-[#e0edff] text-[#2941e0]" />
            <Tile label="Online" value={report?.onlineCollected ?? 0} tone="bg-amber-50 border-amber-200 text-amber-900" />
          </div>
        </section>

        <section>
          <Caption>Revenue breakdown</Caption>
          <div className="grid grid-cols-3 gap-2 text-center">
            <Tile label="Dine in" value={report?.dineIn ?? 0} tone="bg-[#eff6ff] border-[#e0edff] text-[#2941e0]" />
            <Tile label="Takeaway" value={report?.takeaway ?? 0} tone="bg-amber-50 border-amber-200 text-amber-900" />
            <Tile label="Delivery" value={report?.delivery ?? 0} tone="bg-[#f8fafd] border-[#e0edff] text-[#273238]" />
          </div>
        </section>

        <section className="pt-3 border-t border-[#e0edff] space-y-2">
          <Caption>Sales by food category</Caption>
          {!report?.categorySales.length ? (
            <p className="text-xs text-[#616f75] py-2">No food category sales recorded this shift.</p>
          ) : (
            <ul className="space-y-1.5 max-h-48 overflow-y-auto custom-scrollbar pr-1">
              {report.categorySales.map((cat) => (
                <li key={cat.categoryId} className="p-2.5 bg-[#f8fafd] border border-[#e0edff] rounded-[10px] text-xs space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#000000] truncate">{cat.categoryName}</span>
                    <div className="flex items-center gap-2 shrink-0 tabular-nums">
                      <span className="text-[11px] font-semibold text-[#2941e0]">{cat.sharePercent}%</span>
                      <strong className="text-[#000000]">{formatAmount(cat.netRevenue)}</strong>
                    </div>
                  </div>
                  <div className="h-1.5 rounded-full bg-[#e0edff] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#2941e0]"
                      style={{ width: `${cat.netRevenue > 0 ? Math.max(4, cat.sharePercent) : 0}%` }}
                    />
                  </div>
                  <p className="text-[11px] text-[#526066] tabular-nums">
                    {cat.unitsSold} {cat.unitsSold === 1 ? 'item' : 'items'} sold · {cat.orderCount} {cat.orderCount === 1 ? 'order' : 'orders'}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="pt-3 border-t border-[#e0edff] space-y-1 text-xs text-[#526066]">
          <Caption>Checkout charges collected</Caption>
          <Row label="Packing charges" value={formatAmount(report?.packingCharges ?? 0)} />
          <Row label="Tax" value={formatAmount(report?.tax ?? 0)} />
          <Row label="Other charges" value={formatAmount(report?.otherCharges ?? 0)} />
        </section>

        <section className="pt-3 border-t border-[#e0edff] space-y-2">
          <Caption>Inventory consumed this shift</Caption>
          {!report?.ingredients.length ? (
            <p className="text-xs text-[#616f75] py-2">No ingredient consumption recorded this shift.</p>
          ) : (
            <ul className="space-y-1.5 max-h-40 overflow-y-auto custom-scrollbar pr-1">
              {report.ingredients.map((row) => (
                <li key={row.inventoryId} className="p-2.5 bg-white border border-[#e0edff] rounded-[10px] flex justify-between items-center gap-2 text-xs">
                  <div className="min-w-0">
                    <p className="font-semibold text-[#000000] truncate">{row.name}</p>
                    <p className="text-xs text-[#526066] tabular-nums">
                      {formatStockQty(row.qtyConsumed)} {row.unit} · {formatAmount(row.costPerUnit)}/unit
                    </p>
                  </div>
                  <span className={`font-bold shrink-0 tabular-nums ${row.costConsumed > 0 ? 'text-red-700' : 'text-emerald-800'}`}>
                    {formatAmount(row.costConsumed)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="pt-3 border-t border-[#e0edff] space-y-1.5 text-xs text-[#526066]">
          <Row label="Discounted orders" value={String(report?.discountedOrderCount ?? 0)} />
          <div className="bg-[#f8fafd] p-3 rounded-[10px] border border-[#e0edff] space-y-1">
            <p className="font-semibold text-[#273238]">Discounts by staff</p>
            {!report?.discountsByStaff.length ? (
              <p className="text-[#616f75]">No discounts were applied during this shift.</p>
            ) : (
              report.discountsByStaff.map((row) => (
                <div key={row.user} className="flex justify-between">
                  <span className="text-[#273238]">{row.user}</span>
                  <strong className="text-red-700 tabular-nums">{formatAmount(row.amount)}</strong>
                </div>
              ))
            )}
          </div>
          <Row label="Total discounts given" value={`- ${formatAmount(report?.totalDiscounts ?? 0)}`} valueClass="text-red-700" />
          <div className="bg-[#f8fafd] p-3 rounded-[10px] border border-[#e0edff] space-y-1">
            <div className="flex items-center justify-between gap-2">
              <p className="font-semibold text-[#273238]">Instant Price Profit &amp; Loss</p>
              {(report?.priceOverrides?.adjustedLineCount ?? 0) > 0 && (
                <span className="text-[11px] text-[#526066] tabular-nums">
                  {report?.priceOverrides?.adjustedLineCount} item(s) · {report?.priceOverrides?.adjustedOrderCount} order(s)
                </span>
              )}
            </div>
            {(report?.priceOverrides?.adjustedLineCount ?? 0) === 0 ? (
              <p className="text-[#616f75]">No instant price changes recorded during this shift.</p>
            ) : (
              <>
                <div className="flex justify-between">
                  <span className="text-[#273238]">Price profit (+above menu)</span>
                  <strong className="text-emerald-800 tabular-nums">
                    +{formatAmount(report?.priceOverrides?.profit ?? 0)}
                  </strong>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#273238]">Price loss (-below menu)</span>
                  <strong className="text-red-700 tabular-nums">
                    -{formatAmount(report?.priceOverrides?.loss ?? 0)}
                  </strong>
                </div>
                <div className="flex justify-between pt-1 border-t border-[#e0edff]">
                  <span className="font-semibold text-[#273238]">Net price impact</span>
                  <strong
                    className={`tabular-nums ${
                      (report?.priceOverrides?.net ?? 0) > 0
                        ? 'text-emerald-800'
                        : (report?.priceOverrides?.net ?? 0) < 0
                          ? 'text-red-700'
                          : 'text-[#273238]'
                    }`}
                  >
                    {(report?.priceOverrides?.net ?? 0) > 0
                      ? `+${formatAmount(report?.priceOverrides?.net ?? 0)}`
                      : formatAmount(report?.priceOverrides?.net ?? 0)}
                  </strong>
                </div>
              </>
            )}
          </div>
          <Row label="Raw material cost consumed (live)" value={formatAmount(report?.consumedCost ?? 0)} valueClass="text-red-700" />
          <div className={`flex justify-between text-xs font-bold pt-1 ${(report?.grossProfit ?? 0) >= 0 ? 'text-emerald-800' : 'text-red-700'}`}>
            <span>Gross profit / (loss)</span>
            <strong className="tabular-nums">{formatAmount(report?.grossProfit ?? 0)}</strong>
          </div>
          <Row label="Approved shift expenses" value={`- ${formatAmount(report?.shiftExpenses ?? 0)}`} valueClass="text-amber-900" />
          <div className={`flex justify-between text-sm font-bold pt-2 border-t border-[#e0edff] ${(report?.netProfit ?? 0) >= 0 ? 'text-emerald-800' : 'text-red-700'}`}>
            <span>Net shift profit / (loss)</span>
            <strong className="tabular-nums">{formatAmount(report?.netProfit ?? 0)}</strong>
          </div>
        </section>

        <section className="pt-3 border-t border-[#e0edff] space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <Caption>Permanent Closed Shifts Archive ({closedReports.length})</Caption>
              {closedReports.length > 0 && (
                <p className="text-[11px] text-[#526066] -mt-1 tabular-nums">
                  Archived total: <strong className="text-[#000000]">{formatAmount(totalArchivedSales)}</strong> ·{' '}
                  <strong className="text-[#000000]">{totalArchivedOrders}</strong>{' '}
                  {totalArchivedOrders === 1 ? 'order' : 'orders'}
                </p>
              )}
            </div>
            {closedReports.length > 0 && (
              <div className="relative w-full sm:w-56">
                <Search className="w-3.5 h-3.5 text-[#526066] absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden />
                <input
                  type="text"
                  value={shiftSearch}
                  onChange={(e) => setShiftSearch(e.target.value)}
                  placeholder="Filter by date or staff..."
                  aria-label="Filter closed shifts"
                  className="w-full pl-8 pr-3 h-8 text-xs border border-[#788991] rounded-[8px] bg-white text-[#000000] focus:outline-none focus:ring-2 focus:ring-[#2941e0]"
                />
              </div>
            )}
          </div>
          {duplicateMap.size > 0 && (
            <div
              role="alert"
              className="p-2.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs flex items-center gap-2 font-medium"
            >
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" aria-hidden />
              <span>
                {duplicateMap.size} {duplicateMap.size === 1 ? 'shift looks' : 'shifts look'} like possible duplicates.{' '}
                {canManageArchive
                  ? 'Review, edit, or delete duplicate entries below — orders & customers stay saved permanently.'
                  : 'Ask the Owner to review or remove duplicate entries.'}
              </span>
            </div>
          )}
          {filteredClosedReports.length === 0 ? (
            <p className="text-xs text-[#616f75] py-2">
              {closedReports.length === 0 ? 'No closed shift drawer counts recorded yet.' : 'No closed shifts match your filter.'}
            </p>
          ) : (
            <ul className="space-y-2 max-h-72 overflow-y-auto custom-scrollbar pr-1">
              {filteredClosedReports.map((entry) => {
                const { status, variance } = computeDrawerVariance(entry.expectedDrawerCash, entry.countedCash);
                const isDuplicate = duplicateMap.has(entry.id);
                const isConfirmingDelete = confirmDeleteId === entry.id;
                const isDeletingRow = deletingId === entry.id;
                const badgeClass =
                  status === 'EXACT'
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : status === 'OVER'
                      ? 'bg-[#eff6ff] text-[#2941e0] border-[#e0edff]'
                      : 'bg-red-50 text-red-700 border-red-200';
                const badgeLabel =
                  status === 'EXACT'
                    ? 'Exact match'
                    : status === 'OVER'
                      ? `+${formatAmount(variance)} Over`
                      : `-${formatAmount(Math.abs(variance))} Short`;
                return (
                  <li
                    key={entry.id}
                    className={`rounded-[12px] border overflow-hidden ${
                      isDuplicate ? 'border-amber-300 bg-amber-50/40' : 'border-[#e0edff] bg-[#f8fafd]'
                    }`}
                  >
                    <button
                      type="button"
                      disabled={!canInspectHistory}
                      onClick={() => canInspectHistory && setSelectedShift(entry)}
                      aria-label={`Inspect shift closed by ${entry.closedBy} on ${new Date(entry.closedAt).toLocaleDateString()}`}
                      className="w-full text-left p-3 hover:bg-[#eff6ff]/70 text-xs space-y-1.5 transition disabled:opacity-75"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-[#000000]">{entry.closedBy}</span>
                          {entry.role && <span className="text-[#526066]"> ({entry.role})</span>}
                          <span className="text-[#526066]">· {new Date(entry.closedAt).toLocaleString()}</span>
                          {isDuplicate && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[88px] bg-amber-100 border border-amber-300 text-amber-950 text-[10px] font-bold">
                              <AlertTriangle className="w-3 h-3" aria-hidden />
                              Possible duplicate
                            </span>
                          )}
                          {entry.editedBy && (
                            <span className="px-1.5 py-0.5 rounded bg-[#eff6ff] border border-[#c7d9ff] text-[#1f35c4] text-[10px] font-semibold">
                              Edited
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-[88px] border tabular-nums ${badgeClass}`}>
                            {badgeLabel}
                          </span>
                          {canInspectHistory && <ChevronRight className="w-4 h-4 text-[#2941e0]" aria-hidden />}
                        </div>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] text-[#526066] tabular-nums">
                        <div>Expected: <strong className="text-[#000000]">{formatAmount(entry.expectedDrawerCash)}</strong></div>
                        <div>Counted: <strong className="text-[#000000]">{formatAmount(entry.countedCash)}</strong></div>
                        <div>Sales ({entry.orderCount}): <strong className="text-[#000000]">{formatAmount(entry.totalSales)}</strong></div>
                        <div>
                          {entry.netProfit !== undefined ? (
                            <>Profit: <strong className={entry.netProfit >= 0 ? 'text-emerald-800' : 'text-red-700'}>{formatAmount(entry.netProfit)}</strong></>
                          ) : (
                            <span className="text-[#2941e0] font-semibold">View Orders &amp; Customers →</span>
                          )}
                        </div>
                      </div>
                      {entry.denominations && Object.keys(entry.denominations).length > 0 && (
                        <p className="text-[11px] text-[#526066] tabular-nums">
                          Notes: {Object.entries(entry.denominations)
                            .map(([d, q]) => `Rs ${d}×${q}`)
                            .join(', ')}
                          {entry.looseCoins ? ` + Rs ${entry.looseCoins} coins` : ''}
                        </p>
                      )}
                      {entry.note && (
                        <p className="text-[11px] text-[#273238] italic">Note: {entry.note}</p>
                      )}
                    </button>
                    {canManageArchive && (
                      <div className="px-3 py-2 border-t border-[#e0edff]/80 bg-white/80 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        {isConfirmingDelete ? (
                          <>
                            <span className="font-semibold text-red-800">
                              Delete shift entry? Orders &amp; customers stay permanently saved.
                            </span>
                            <div className="flex items-center gap-1.5 ml-auto">
                              <button
                                type="button"
                                disabled={isDeletingRow}
                                onClick={() => setConfirmDeleteId(null)}
                                className="px-2.5 h-7 rounded-[6px] border border-[#788991] bg-white hover:bg-[#eff6ff] text-[#273238] font-semibold"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                disabled={isDeletingRow}
                                onClick={() => void handleDeleteShift(entry.id)}
                                className="px-2.5 h-7 rounded-[6px] bg-red-600 hover:bg-red-700 text-white font-semibold disabled:opacity-50"
                              >
                                {isDeletingRow ? 'Deleting…' : 'Delete Shift'}
                              </button>
                            </div>
                          </>
                        ) : (
                          <div className="flex items-center gap-1.5 ml-auto">
                            <button
                              type="button"
                              onClick={() => setEditingShift(entry)}
                              aria-label={`Edit shift closed by ${entry.closedBy}`}
                              className="inline-flex items-center gap-1 px-2.5 h-7 rounded-[6px] border border-[#2941e0] bg-[#eff6ff] hover:bg-[#dbeafe] text-[#2941e0] font-semibold transition"
                            >
                              <Pencil className="w-3 h-3" aria-hidden /> Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(entry.id)}
                              aria-label={`Delete shift closed by ${entry.closedBy}`}
                              className="inline-flex items-center gap-1 px-2.5 h-7 rounded-[6px] border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 font-semibold transition"
                            >
                              <Trash2 className="w-3 h-3" aria-hidden /> Delete
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
          </>
        )}
      </div>
    </Modal>
  );
}

function Caption({ children }: { children: React.ReactNode }) {
  return <p className="text-xs font-bold uppercase tracking-wide text-[#273238] mb-1.5">{children}</p>;
}

function Row({ label, value, strong, valueClass }: {
  label: string;
  value: string;
  strong?: boolean;
  valueClass?: string;
}) {
  return (
    <div className={`flex justify-between gap-2 ${strong ? 'font-bold text-[#000000] pt-1 border-t border-[#e0edff]' : ''}`}>
      <span>{label}:</span>
      <strong className={`tabular-nums ${valueClass ?? 'text-[#000000]'}`}>{value}</strong>
    </div>
  );
}

function Tile({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className={`border rounded-[10px] p-2.5 ${tone}`}>
      <span className="block text-xs text-[#526066]">{label}</span>
      <strong className="tabular-nums text-sm font-bold">{formatAmount(value)}</strong>
    </div>
  );
}
