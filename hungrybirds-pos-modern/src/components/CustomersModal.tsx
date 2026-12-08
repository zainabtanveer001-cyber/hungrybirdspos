import { useMemo, useState } from 'react';
import { ChevronLeft, Download, Search } from 'lucide-react';
import { db } from '../lib/db';
import { normalizePhone, saleCustomerPhone } from '../lib/customers';
import { datedFilename, downloadCsv } from '../lib/export';
import { useLive } from '../lib/useLive';
import { formatAmount } from '../lib/format';
import { Modal } from './Modal';
import type { Customer } from '../lib/db/types';

export function CustomersModal({ onClose }: { onClose: () => void }) {
  const customers = useLive(() => db.customers.toArray(), []) ?? [];
  const [search, setSearch] = useState('');
  const [sortOrders, setSortOrders] = useState<'asc' | 'desc' | null>(null);
  const [selected, setSelected] = useState<Customer | null>(null);

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    const digitQuery = search.replace(/\D/g, '');
    let list = customers
      .filter((c) => {
        if (!query) return true;
        if ((c.name || '').toLowerCase().includes(query) || (c.phone || '').includes(query)) return true;
        return digitQuery.length > 0 && (c.phone || '').replace(/\D/g, '').includes(digitQuery);
      })
      .sort((a, b) => (b.lastVisit || '').localeCompare(a.lastVisit || ''));
    if (sortOrders) {
      list.sort((a, b) => sortOrders === 'asc' ? a.totalOrders - b.totalOrders : b.totalOrders - a.totalOrders);
    }
    return list;
  }, [customers, search, sortOrders]);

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

  return (
    <Modal title={selected ? 'Customer History' : 'Customer CRM'} onClose={onClose} wide>
      {selected ? (
        <CustomerHistory customer={selected} onBack={() => setSelected(null)} onUpdate={(c) => setSelected(c)} />
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" aria-hidden />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by name or phone..."
                aria-label="Search customers"
                className="w-full pl-10 pr-4 py-2.5 text-sm ring-1 ring-gray-200 rounded-2xl bg-white focus:outline-none focus:ring-2 focus:ring-purple-500 shadow-inner"
              />
            </div>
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
                    <p className="font-bold text-sm text-gray-800 truncate">{c.name || 'Unnamed Customer'}</p>
                    <p className="text-[11px] text-gray-500">
                      {c.phone} • Last visit: {c.lastVisit ? new Date(c.lastVisit).toLocaleDateString() : '—'}
                    </p>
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

function CustomerHistory({ customer, onBack, onUpdate }: { customer: Customer; onBack: () => void; onUpdate: (c: Customer) => void }) {
  const sales = useLive(() => db.sales.toArray(), []) ?? [];
  const [saved, setSaved] = useState(false);

  const targetPhone = normalizePhone(customer.phone);
  const orders = useMemo(
    () =>
      sales
        .filter((s) => {
          if (targetPhone) return saleCustomerPhone(s) === targetPhone;
          return (s.customer?.phone || s.deliveryInfo?.phone) === customer.phone;
        })
        .sort((a, b) => b.timestamp.localeCompare(a.timestamp)),
    [sales, customer.phone, targetPhone],
  );

  async function saveName() {
    const trimmed = (customer.name || '').trim();
    const updated = { ...customer, name: trimmed, updatedAt: new Date().toISOString() };
    await db.customers.put(updated);
    onUpdate(updated);
    setSaved(true);
    setTimeout(() => setSaved(false), 1800);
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

      <h4 className="text-xs font-black text-gray-700 uppercase tracking-wider pt-2 border-t border-gray-100">
        Past Orders
      </h4>
      {orders.length === 0 ? (
        <p className="text-gray-400 text-xs text-center py-4">No past orders found for this customer.</p>
      ) : (
        <ul className="space-y-2 max-h-[40vh] overflow-y-auto custom-scrollbar pr-1">
          {orders.map((sale) => (
            <li key={sale.id} className="p-2.5 bg-white rounded-lg border border-gray-200 flex justify-between items-start gap-2 text-xs">
              <div className="min-w-0">
                <p className="font-bold text-gray-800">
                  Order #{sale.id} · {(sale.orderType || 'DINE_IN').replace('_', ' ')}
                </p>
                <p className="text-[10px] text-gray-500">{new Date(sale.timestamp).toLocaleString()}</p>
                <p className="text-[11px] text-gray-600 truncate mt-0.5">
                  {(sale.items || []).map((i) => `${i.name} ×${i.qty}`).join(', ')}
                </p>
              </div>
              <p className="font-bold text-emerald-700 shrink-0 tabular-nums">{formatAmount(sale.total || 0)}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
