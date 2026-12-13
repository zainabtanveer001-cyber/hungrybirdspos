import { useMemo, useRef, useState } from 'react';
import { ChevronLeft, ContactRound, Download, Printer, RefreshCw, Search, Share2, Upload } from 'lucide-react';
import { db } from '../lib/db';
import { logAudit } from '../lib/audit';
import {
  canonicalPhoneDigits,
  getSaleOrderNumber,
  phonesMatchQuery,
  searchSales,
} from '../lib/orderSearch';
import { datedFilename, downloadCsv, downloadVcf } from '../lib/export';
import { defaultGoogleContactsConfig } from '../lib/googleContacts';
import {
  canManageContactsSync,
  exportCustomersToVcf,
  importPhoneContactsToDb,
  parseImportedContactsFile,
} from '../lib/phoneContacts';
import { getSaleSharePhone, printReceipt, shareReceipt } from '../lib/receipt';
import { isSyncEnabled, syncFullHistory } from '../lib/sync';
import { useLive } from '../lib/useLive';
import { formatAmount } from '../lib/format';
import { GoogleContactsSyncPanel } from './GoogleContactsSyncPanel';
import { Modal } from './Modal';
import type { GoogleContactsSyncHandle } from '../hooks/useGoogleContactsSync';
import type { Customer, Sale, UserRole } from '../lib/db/types';

function createFallbackGoogleSync(): GoogleContactsSyncHandle {
  return {
    enabled: true,
    status: 'disconnected',
    config: defaultGoogleContactsConfig(),
    lastResult: null,
    syncing: false,
    connect: async () => {},
    reconnect: async () => {},
    disconnect: () => {},
    syncNow: async () => null,
    updateConfig: async (patch) => ({ ...defaultGoogleContactsConfig(), ...patch }),
    pushCustomer: async () => {},
  };
}

export function CustomersModal({
  onClose,
  username = 'Staff',
  role,
  googleSync,
  notify = () => {},
}: {
  onClose: () => void;
  username?: string;
  role?: UserRole;
  googleSync?: GoogleContactsSyncHandle;
  notify?: (message: string) => void;
}) {
  const rawCustomers = useLive(() => db.customers.toArray(), []);
  const customers = useMemo(() => rawCustomers ?? [], [rawCustomers]);
  const [search, setSearch] = useState('');
  const [sortOrders, setSortOrders] = useState<'asc' | 'desc' | null>(null);
  const [selected, setSelected] = useState<Customer | null>(null);
  const [syncingHistory, setSyncingHistory] = useState(false);
  const [importingFile, setImportingFile] = useState(false);
  const importInputRef = useRef<HTMLInputElement>(null);
  const cloudEnabled = isSyncEnabled();
  const canManageSync = canManageContactsSync(role);
  const activeGoogleSync = googleSync ?? createFallbackGoogleSync();

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    const list = customers
      .filter((c) => {
        if (!query) return true;
        if ((c.name || '').toLowerCase().includes(query) || (c.phone || '').includes(query)) return true;
        return phonesMatchQuery(c.phone, search, 2);
      })
      .sort((a, b) => (b.lastVisit || '').localeCompare(a.lastVisit || ''));
    if (sortOrders) {
      list.sort((a, b) => sortOrders === 'asc' ? a.totalOrders - b.totalOrders : b.totalOrders - a.totalOrders);
    }
    return list;
  }, [customers, search, sortOrders]);

  async function handleSyncFullHistory() {
    setSyncingHistory(true);
    try {
      const res = await syncFullHistory();
      if (!res.ok) {
        notify('Cloud archive sync is unavailable right now.');
      } else {
        notify(
          `Synced archive: ${res.customersPulled} customer${res.customersPulled === 1 ? '' : 's'} & ${res.salesPulled} order${res.salesPulled === 1 ? '' : 's'} checked.`,
        );
      }
    } finally {
      setSyncingHistory(false);
    }
  }

  function exportCustomersCsv() {
    downloadCsv(
      datedFilename('Customers_CRM'),
      ['Name', 'Phone', 'Total Orders', 'Total Spent (Rs)', 'Loyalty Points', 'Last Visit'],
      filtered.map((c) => [
        c.name || 'Unnamed Customer',
        c.phone || '',
        c.totalOrders || 0,
        (Number(c.totalSpent) || 0).toFixed(2),
        c.loyaltyPoints || 0,
        c.lastVisit ? new Date(c.lastVisit).toLocaleString() : '',
      ]),
    );
  }

  function exportCustomersVcf() {
    if (filtered.length === 0) {
      notify('No customers to export.');
      return;
    }
    const vcf = exportCustomersToVcf(filtered, activeGoogleSync.config.labelName);
    if (!vcf) {
      notify('No customers have valid phone numbers for phone export.');
      return;
    }
    downloadVcf(datedFilename('Customers_Phone_Contacts', 'vcf'), vcf);
    void logAudit('CONTACTS_EXPORTED', `Exported ${filtered.length} customers as vCard (.vcf)`, username);
    notify(`Exported ${filtered.length} contact${filtered.length === 1 ? '' : 's'} for phone (.vcf).`);
  }

  async function handleImportContactsFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setImportingFile(true);
    try {
      const text = await file.text();
      const parsed = parseImportedContactsFile(file.name, text);
      if (parsed.length === 0) {
        notify('No valid phone contacts found in that .vcf or CSV file.');
        return;
      }
      const res = await importPhoneContactsToDb(parsed, 'VCARD');
      void logAudit(
        'CONTACTS_IMPORTED',
        `Imported contacts from ${file.name} (+${res.added} added, ${res.updated} updated, ${res.skipped} unchanged)`,
        username,
      );
      notify(
        `Contacts imported: +${res.added} new, ${res.updated} updated${res.skipped > 0 ? ` (${res.skipped} unchanged)` : ''}.`,
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to import contact file.');
    } finally {
      setImportingFile(false);
    }
  }

  return (
    <Modal title={selected ? 'Customer History' : 'Customer CRM'} onClose={onClose} wide>
      {selected ? (
        <CustomerHistory
          customer={selected}
          username={username}
          notify={notify}
          onBack={() => setSelected(null)}
          onUpdate={(c) => setSelected(c)}
          onSavedName={(c) => {
            if (canManageSync) void activeGoogleSync.pushCustomer(c.phone);
          }}
        />
      ) : (
        <div className="space-y-3">
          {canManageSync && <GoogleContactsSyncPanel sync={activeGoogleSync} notify={notify} />}

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" aria-hidden />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by name or phone (e.g. 0309... or +92309...)..."
                aria-label="Search customers"
                className="w-full pl-10 pr-4 py-2.5 text-sm ring-1 ring-gray-200 rounded-2xl bg-white focus:outline-none focus:ring-2 focus:ring-purple-500 shadow-inner"
              />
            </div>
            {cloudEnabled && (
              <button
                type="button"
                disabled={syncingHistory}
                onClick={() => void handleSyncFullHistory()}
                className="shrink-0 inline-flex items-center gap-1.5 px-3 h-10 rounded-[10px] border border-[#e0edff] bg-[#eff6ff] hover:border-[#2941e0] text-xs font-semibold text-[#2941e0] transition disabled:opacity-60"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingHistory ? 'animate-spin' : ''}`} aria-hidden />
                {syncingHistory ? 'Syncing…' : 'Sync Full History'}
              </button>
            )}
            {canManageSync && (
              <>
                <input
                  ref={importInputRef}
                  type="file"
                  accept=".vcf,.vcard,.csv,text/vcard,text/csv"
                  aria-label="Import .vcf or CSV contacts file"
                  onChange={(e) => void handleImportContactsFile(e)}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={importingFile}
                  onClick={() => importInputRef.current?.click()}
                  className="shrink-0 inline-flex items-center gap-1.5 px-3 h-10 rounded-[10px] border border-[#788991] bg-white hover:bg-[#eff6ff] hover:border-[#2941e0] text-xs font-semibold text-[#273238] transition disabled:opacity-60"
                >
                  <Upload className="w-3.5 h-3.5" aria-hidden />
                  {importingFile ? 'Importing…' : 'Import .vcf / CSV'}
                </button>
              </>
            )}
            <button
              type="button"
              onClick={exportCustomersVcf}
              className="shrink-0 inline-flex items-center gap-1.5 px-3 h-10 rounded-[10px] border border-[#788991] bg-white hover:bg-[#eff6ff] hover:border-[#2941e0] text-xs font-semibold text-[#273238] transition"
            >
              <ContactRound className="w-3.5 h-3.5" aria-hidden /> Export Phone (.vcf)
            </button>
            <button
              type="button"
              onClick={exportCustomersCsv}
              className="shrink-0 inline-flex items-center gap-1.5 px-3 h-10 rounded-[10px] border border-[#788991] bg-white hover:bg-[#eff6ff] hover:border-[#2941e0] text-xs font-semibold text-[#273238] transition"
            >
              <Download className="w-3.5 h-3.5" aria-hidden /> Export CSV
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-2">
              <span className="text-gray-500">Sort by orders:</span>
              <button
                type="button"
                onClick={() => setSortOrders(sortOrders === 'asc' ? null : 'asc')}
                className={`px-2 py-1 rounded-lg border text-xs font-semibold ${
                  sortOrders === 'asc'
                    ? 'bg-purple-600 text-white border-purple-600'
                    : 'bg-white text-gray-500 border-gray-200 hover:bg-gray-50'
                }`}
              >
                ▲
              </button>
              <button
                type="button"
                onClick={() => setSortOrders(sortOrders === 'desc' ? null : 'desc')}
                className={`px-2 py-1 rounded-lg border text-xs font-semibold ${
                  sortOrders === 'desc'
                    ? 'bg-purple-600 text-white border-purple-600'
                    : 'bg-white text-gray-500 border-gray-200 hover:bg-gray-50'
                }`}
              >
                ▼
              </button>
              {sortOrders !== null && (
                <button
                  type="button"
                  onClick={() => setSortOrders(null)}
                  className="text-[10px] text-gray-400 hover:text-gray-600 underline"
                >
                  Reset
                </button>
              )}
            </div>
            <span className="text-gray-500 font-medium tabular-nums">
              {filtered.length} {filtered.length === 1 ? 'customer' : 'customers'} saved permanently
            </span>
          </div>
          {filtered.length === 0 ? (
            <p className="text-gray-400 text-xs text-center py-6">
              No customers found. Enter a customer phone during checkout to save them here.
            </p>
          ) : (
            <div className="space-y-2 max-h-[55vh] overflow-y-auto custom-scrollbar pr-1">
              {filtered.map((c) => (
                <button
                  key={c.phone}
                  type="button"
                  onClick={() => setSelected(c)}
                  className="w-full p-3 bg-white rounded-xl border border-gray-200 shadow-sm flex justify-between items-center gap-3 text-left hover:bg-purple-50 transition"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="font-bold text-sm text-gray-800 truncate">{c.name || 'Unnamed Customer'}</p>
                      {(c.source === 'GOOGLE' || c.googleResourceName) && (
                        <span className="px-1.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-semibold">
                          Google
                        </span>
                      )}
                      {c.source === 'VCARD' && !c.googleResourceName && (
                        <span className="px-1.5 py-0.5 rounded-full bg-[#eff6ff] border border-[#e0edff] text-[#2941e0] text-[10px] font-semibold">
                          Phone
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-gray-500">
                      {c.phone} • Last visit: {c.lastVisit ? new Date(c.lastVisit).toLocaleDateString() : '—'}
                    </p>
                    {c.address && <p className="text-[11px] text-gray-500 truncate">{c.address}</p>}
                  </div>
                  <div className="text-right shrink-0">
                    <p className="font-bold text-purple-700 text-xs">{formatAmount(c.totalSpent || 0)}</p>
                    <p className="text-[10px] text-gray-500">
                      {c.totalOrders || 0} orders • {c.loyaltyPoints || 0} pts
                    </p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

function CustomerHistory({
  customer,
  username,
  notify,
  onBack,
  onUpdate,
  onSavedName,
}: {
  customer: Customer;
  username: string;
  notify: (message: string) => void;
  onBack: () => void;
  onUpdate: (c: Customer) => void;
  onSavedName?: (c: Customer) => void;
}) {
  const rawSales = useLive(() => db.sales.toArray(), []);
  const sales = useMemo(() => rawSales ?? [], [rawSales]);
  const [saved, setSaved] = useState(false);
  const [orderSearch, setOrderSearch] = useState('');

  const targetCanon = canonicalPhoneDigits(customer.phone || customer.id);
  const orders = useMemo(() => {
    const matched = sales.filter((s) => {
      const custPhone = s.customer?.phone;
      const delivPhone = s.deliveryInfo?.phone;
      if (targetCanon && targetCanon.length >= 5) {
        return (
          canonicalPhoneDigits(custPhone) === targetCanon ||
          canonicalPhoneDigits(delivPhone) === targetCanon
        );
      }
      return custPhone === customer.phone || delivPhone === customer.phone;
    });
    return searchSales(matched, orderSearch, 'all');
  }, [sales, customer.phone, targetCanon, orderSearch]);

  async function saveName() {
    const trimmed = (customer.name || '').trim();
    const updated = { ...customer, name: trimmed, updatedAt: new Date().toISOString() };
    await db.customers.put(updated);
    onUpdate(updated);
    onSavedName?.(updated);
    setSaved(true);
    setTimeout(() => setSaved(false), 1800);
  }

  async function handlePrint(sale: Sale) {
    try {
      const how = await printReceipt(sale);
      const code = getSaleOrderNumber(sale) || `HBR-${sale.id ?? ''}`;
      notify(how === 'browser' ? `Printing Order #${code} from browser.` : `Reprinted Order #${code}.`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Print failed.');
    }
  }

  async function handleShare(sale: Sale) {
    try {
      const { phone } = await shareReceipt(sale);
      const code = getSaleOrderNumber(sale) || `HBR-${sale.id ?? ''}`;
      await logAudit(
        'RECEIPT_SHARED',
        `Receipt for Order #${code} shared${phone ? ` on WhatsApp (${phone})` : ''}`,
        username,
        sale.id,
      );
      notify(phone ? `Opening WhatsApp chat for +${phone}…` : `Sharing receipt for Order #${code}…`);
    } catch {
      notify('Failed to share receipt.');
    }
  }

  return (
    <div className="space-y-3">
      <button type="button" onClick={onBack} className="text-xs text-purple-700 font-bold hover:underline flex items-center gap-1">
        <ChevronLeft className="w-3.5 h-3.5" aria-hidden /> Back to customer list
      </button>

      <div className="p-3 bg-purple-50 border border-purple-200 rounded-xl space-y-2">
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={customer.name || ''}
            onChange={(e) => {
              setSaved(false);
              onUpdate({ ...customer, name: e.target.value });
            }}
            onKeyDown={(e) => e.key === 'Enter' && void saveName()}
            placeholder="Customer name"
            aria-label="Customer name"
            className="flex-1 p-1.5 text-sm border-0 ring-1 ring-gray-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-purple-500 min-h-9"
          />
          <button
            type="button"
            onClick={saveName}
            className="text-[10px] font-bold px-2.5 py-1 bg-purple-600 text-white hover:bg-purple-700 rounded-lg min-h-9"
          >
            {saved ? 'Saved' : 'Save'}
          </button>
        </div>
        <p className="text-xs text-gray-600">{customer.phone}</p>
        {customer.address && <p className="text-xs text-gray-600">{customer.address}</p>}
        <div className="flex gap-4 mt-1 text-xs">
          <span>
            <strong className="text-purple-700">{customer.totalOrders || 0}</strong> orders
          </span>
          <span>
            <strong className="text-purple-700">{formatAmount(customer.totalSpent || 0)}</strong> spent
          </span>
          <span>
            <strong className="text-purple-700">{customer.loyaltyPoints || 0}</strong> points
          </span>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-gray-100">
        <h4 className="text-xs font-black text-gray-700 uppercase tracking-wider">
          Past Orders ({orders.length})
        </h4>
        <input
          type="text"
          value={orderSearch}
          onChange={(e) => setOrderSearch(e.target.value)}
          placeholder="Find order # or item..."
          aria-label="Search customer orders"
          className="px-2.5 py-1 text-xs ring-1 ring-gray-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-purple-500 min-w-[160px]"
        />
      </div>
      {orders.length === 0 ? (
        <p className="text-gray-400 text-xs text-center py-4">No past orders found for this customer.</p>
      ) : (
        <ul className="space-y-2 max-h-[40vh] overflow-y-auto custom-scrollbar pr-1">
          {orders.map((sale) => {
            const orderCode = getSaleOrderNumber(sale) || `HBR-${sale.id ?? ''}`;
            const sharePhone = getSaleSharePhone(sale);
            return (
              <li
                key={sale.id ?? `${sale.cloudId}-${sale.timestamp}`}
                className={`p-2.5 rounded-lg border flex flex-col gap-1.5 text-xs ${
                  sale.voided ? 'bg-gray-50 border-red-200 opacity-90' : 'bg-white border-gray-200'
                }`}
              >
                <div className="flex justify-between items-start gap-2">
                  <div className="min-w-0">
                    <p className="font-bold text-gray-800 flex flex-wrap items-center gap-1.5">
                      <span>
                        Order #{orderCode} · {(sale.orderType || 'DINE_IN').replace('_', ' ')}
                      </span>
                      {sale.voided && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-red-50 text-red-700 border border-red-200">
                          {sale.voidReason === 'REPLACED_BY_EDIT' ? 'EDITED' : 'VOIDED'}
                        </span>
                      )}
                    </p>
                    <p className="text-[10px] text-gray-500">{new Date(sale.timestamp).toLocaleString()}</p>
                    <p className="text-[11px] text-gray-600 truncate mt-0.5">
                      {(sale.items || []).map((i) => `${i.name} ×${i.qty}`).join(', ')}
                    </p>
                  </div>
                  <p className="font-bold text-emerald-700 shrink-0 tabular-nums">{formatAmount(sale.total || 0)}</p>
                </div>
                <div className="flex items-center justify-end gap-1.5 pt-1 border-t border-gray-100">
                  <button
                    type="button"
                    onClick={() => void handlePrint(sale)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-gray-300 bg-white hover:bg-gray-50 text-[11px] font-semibold text-gray-700"
                  >
                    <Printer className="w-3 h-3" aria-hidden /> Print
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleShare(sale)}
                    title={sharePhone ? `Send directly to +${sharePhone}` : 'Share on WhatsApp'}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-[11px] font-semibold text-emerald-800"
                  >
                    <Share2 className="w-3 h-3" aria-hidden /> Share
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
