import { useEffect, useId, useState } from 'react';
import { UserRound, X } from 'lucide-react';
import { db } from '../lib/db';
import { useLive } from '../lib/useLive';
import { canonicalPhoneDigits } from '../lib/orderSearch';
import {
  applyCustomerSuggestion,
  getCustomer,
  isCustomerAlreadySelected,
  normalizePhone,
  searchCustomerSuggestions,
} from '../lib/customers';
import { formatAmount } from '../lib/format';
import type { Customer, CustomerInfo, OrderType } from '../lib/db/types';

export function CustomerPanel({
  orderType,
  customer,
  loyaltyBalance,
  loyaltyPoints,
  defaultActiveField = null,
  onChange,
  onRedeem,
}: {
  orderType: OrderType;
  customer: CustomerInfo;
  loyaltyBalance: number;
  loyaltyPoints: number;
  defaultActiveField?: 'name' | 'phone' | null;
  onChange: (customer: CustomerInfo) => void;
  onRedeem: (points: number) => void;
}) {
  const liveCustomers = useLive(() => db.customers.toArray(), []);
  const [lookup, setLookup] = useState<Customer | null>(null);
  const [newCustomer, setNewCustomer] = useState(false);
  const [activeField, setActiveField] = useState<'name' | 'phone' | null>(defaultActiveField);
  const [highlightIndex, setHighlightIndex] = useState(0);

  const idPrefix = useId();
  const phoneId = `${idPrefix}-phone`;
  const nameId = `${idPrefix}-name`;
  const addressId = `${idPrefix}-address`;
  const redeemId = `${idPrefix}-redeem`;
  const listboxId = `${idPrefix}-suggestions`;

  const phone = customer.phone ?? '';

  useEffect(() => {
    let active = true;
    const normalized = normalizePhone(phone);
    if (!normalized) {
      setLookup(null);
      setNewCustomer(false);
      return;
    }
    getCustomer(normalized).then((found) => {
      if (!active) return;
      setLookup(found ?? null);
      setNewCustomer(!found);
      if (found) {
        const nextName = !customer.name && found.name ? found.name : customer.name;
        const nextAddress =
          orderType === 'DELIVERY' && !customer.address && found.address ? found.address : customer.address;
        if (nextName !== customer.name || nextAddress !== customer.address) {
          onChange({
            ...customer,
            ...(nextName ? { name: nextName } : {}),
            ...(nextAddress ? { address: nextAddress } : {}),
          });
        }
      }
    });
    return () => {
      active = false;
    };
    // Only re-look up when the phone changes; name edits must not refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone]);

  const activeQuery = activeField === 'name' ? (customer.name ?? '') : activeField === 'phone' ? phone : '';
  const rawSuggestions = activeField
    ? searchCustomerSuggestions(liveCustomers ?? [], activeQuery, activeField, 6)
    : [];
  const suggestions =
    rawSuggestions.length === 1 && isCustomerAlreadySelected(customer, rawSuggestions[0])
      ? []
      : rawSuggestions;
  const clampedIndex = suggestions.length > 0 ? Math.min(highlightIndex, suggestions.length - 1) : 0;

  function handleSelectSuggestion(selected: Customer) {
    const prevCanon = canonicalPhoneDigits(customer.phone);
    const nextCanon = canonicalPhoneDigits(selected.phone || selected.id);
    if (prevCanon !== nextCanon && loyaltyPoints > 0) {
      onRedeem(0);
    }
    onChange(applyCustomerSuggestion(customer, selected, orderType));
    setActiveField(null);
    setHighlightIndex(0);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Escape') {
      if (activeField !== null) {
        setActiveField(null);
        setHighlightIndex(0);
      }
      return;
    }
    if (suggestions.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightIndex((clampedIndex + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightIndex((clampedIndex - 1 + suggestions.length) % suggestions.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      handleSelectSuggestion(suggestions[clampedIndex]);
    }
  }

  const isDelivery = orderType === 'DELIVERY';
  const valid = !!normalizePhone(phone);
  const hasAnyValue = Boolean(phone || customer.name || customer.address || loyaltyPoints > 0);
  const inputCls =
    'w-full px-3 h-9 border border-[#788991] rounded-[10px] bg-white text-sm text-[#000000] placeholder:text-[#616f75] focus:outline-none focus:ring-2 focus:ring-[#2941e0] focus:border-[#2941e0] transition';

  return (
    <div className="p-3 rounded-2xl border border-[#e0edff] bg-[#eff6ff]/70 space-y-2 text-sm">
      <div className="flex justify-between items-center gap-2 border-b border-[#e0edff] pb-1.5">
        <span className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-[#273238]">
          <UserRound className="w-3.5 h-3.5 text-[#2941e0] shrink-0" aria-hidden />
          <span>{isDelivery ? 'Delivery Info' : 'Customer / Loyalty'}</span>
          {isDelivery && (
            <span className="text-[11px] bg-red-50 text-red-700 border border-red-200 px-2 py-0.5 rounded-full font-semibold">
              Min Rs 500
            </span>
          )}
        </span>
        {hasAnyValue && (
          <button
            type="button"
            onClick={() => {
              onChange({});
              onRedeem(0);
              setActiveField(null);
            }}
            className="text-xs font-medium text-[#273238] hover:text-red-700 hover:border-red-300 bg-white px-2.5 min-h-9 rounded-[8px] border border-[#788991] flex items-center gap-1 shrink-0 transition-colors"
          >
            <X className="w-3.5 h-3.5" aria-hidden /> Clear
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <div>
          <label htmlFor={phoneId} className="block text-xs font-medium text-[#273238] mb-1">
            Phone Number{isDelivery ? ' *' : ''}
          </label>
          <input
            id={phoneId}
            type="tel"
            role="combobox"
            autoComplete="off"
            aria-autocomplete="list"
            aria-expanded={activeField === 'phone' && suggestions.length > 0}
            aria-controls={listboxId}
            value={phone}
            onFocus={() => {
              setActiveField('phone');
              setHighlightIndex(0);
            }}
            onChange={(e) => {
              onChange({ ...customer, phone: e.target.value });
              setActiveField('phone');
              setHighlightIndex(0);
            }}
            onBlur={() => setActiveField((prev) => (prev === 'phone' ? null : prev))}
            onKeyDown={handleKeyDown}
            placeholder="0300 1234567"
            className={inputCls}
          />
        </div>
        <div>
          <label htmlFor={nameId} className="block text-xs font-medium text-[#273238] mb-1">
            Customer Name
          </label>
          <input
            id={nameId}
            type="text"
            role="combobox"
            autoComplete="off"
            aria-autocomplete="list"
            aria-expanded={activeField === 'name' && suggestions.length > 0}
            aria-controls={listboxId}
            value={customer.name ?? ''}
            onFocus={() => {
              setActiveField('name');
              setHighlightIndex(0);
            }}
            onChange={(e) => {
              onChange({ ...customer, name: e.target.value });
              setActiveField('name');
              setHighlightIndex(0);
            }}
            onBlur={() => setActiveField((prev) => (prev === 'name' ? null : prev))}
            onKeyDown={handleKeyDown}
            placeholder="Type name to search..."
            className={inputCls}
          />
        </div>
      </div>

      {suggestions.length > 0 && (
        <div
          id={listboxId}
          role="listbox"
          aria-label="Matching saved customers"
          className="rounded-xl border border-[#c7d7ff] bg-white shadow-md divide-y divide-gray-100 max-h-56 overflow-y-auto"
        >
          {suggestions.map((item, idx) => {
            const isHighlighted = idx === clampedIndex;
            const isGoogle = item.source === 'GOOGLE' || Boolean(item.googleResourceName);
            return (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={isHighlighted}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleSelectSuggestion(item)}
                className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 transition-colors ${
                  isHighlighted ? 'bg-[#eff6ff]' : 'hover:bg-[#eff6ff]/60'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold text-xs text-[#000000] truncate">
                      {item.name || 'Unnamed Customer'}
                    </span>
                    {isGoogle && (
                      <span className="px-1.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-semibold">
                        Google
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-[#2941e0] font-medium tabular-nums">
                    {item.phone}
                    {item.address ? <span className="text-[#526066] font-normal"> · {item.address}</span> : null}
                  </p>
                </div>
                <div className="text-right shrink-0 text-[10px] text-[#526066] tabular-nums">
                  <p className="font-semibold text-[#273238]">{item.totalOrders || 0} orders</p>
                  <p>{item.loyaltyPoints || 0} pts</p>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {isDelivery && (
        <div>
          <label htmlFor={addressId} className="block text-xs font-medium text-[#273238] mb-1">
            Delivery Address / Landmark
          </label>
          <input
            id={addressId}
            type="text"
            value={customer.address ?? ''}
            onChange={(e) => onChange({ ...customer, address: e.target.value })}
            placeholder="Street, block, or nearest landmark"
            className={inputCls}
          />
        </div>
      )}

      {valid && lookup && (
        <div className="text-xs font-medium bg-white border border-[#e0edff] text-[#273238] p-2 rounded-[10px] tabular-nums">
          Returning customer: <strong>{lookup.totalOrders || 0} orders</strong> · Spent{' '}
          <strong>{formatAmount(lookup.totalSpent || 0)}</strong> ·{' '}
          <strong className="text-[#2941e0]">{lookup.loyaltyPoints || 0} pts</strong>
        </div>
      )}

      {valid && newCustomer && (
        <div className="text-xs font-medium bg-white border border-[#e0edff] text-[#526066] p-2 rounded-[10px]">
          New customer — profile will be saved automatically on checkout.
        </div>
      )}

      {valid && loyaltyBalance > 0 && (
        <div className="flex items-center justify-between gap-3 bg-amber-50 border border-amber-300 p-2 rounded-[10px]">
          <label htmlFor={redeemId} className="text-xs font-semibold text-amber-900">
            Redeem Points (max {loyaltyBalance}):
          </label>
          <input
            id={redeemId}
            type="number"
            min={0}
            max={loyaltyBalance}
            value={loyaltyPoints || ''}
            placeholder="0"
            onChange={(e) => onRedeem(Math.min(loyaltyBalance, Math.max(0, Number(e.target.value) || 0)))}
            className="w-20 sm:w-24 px-2.5 h-9 border border-amber-400 rounded-[8px] text-sm font-semibold text-right bg-white focus:outline-none focus:ring-2 focus:ring-[#2941e0] text-amber-950 tabular-nums"
          />
        </div>
      )}
    </div>
  );
}
