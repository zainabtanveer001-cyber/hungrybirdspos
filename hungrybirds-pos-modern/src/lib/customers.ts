import { db } from './db';
import { roundAmount } from './format';
import { canonicalPhoneDigits, isActiveSale, phonesMatchQuery } from './orderSearch';
import type { Customer, CustomerInfo, OrderType, Sale } from './db/types';

export const LOYALTY_EARN_RATE = 100; // Rs spent per point earned

export interface ShiftCustomerRow {
  key: string;
  name: string;
  phone: string;
  address: string;
  orderCount: number;
  totalSpent: number;
  lastOrderAt: string;
}

/** Strips formatting characters (spaces, dashes, +) and accepts 5–15 digit phone numbers as customer ids. */
export function normalizePhone(phone: string | undefined): string {
  const digits = String(phone || '').replace(/\D/g, '');
  return /^\d{5,15}$/.test(digits) ? digits : '';
}

export function saleCustomerPhone(sale: Sale): string {
  return normalizePhone(sale.customer?.phone || sale.deliveryInfo?.phone);
}

export function saleCustomerName(sale: Sale): string {
  return String(sale.customer?.name || sale.deliveryInfo?.name || '').trim();
}

function saleCustomerAddress(sale: Sale): string {
  return String(sale.deliveryInfo?.address || sale.customer?.address || '').trim();
}

/**
 * Resolves a customer profile by exact normalized id or canonical digit core
 * (so `+92 300 1234567`, `00923001234567`, and `03001234567` find the same profile).
 */
export async function findCustomerByCanonicalPhone(phone: string | undefined): Promise<Customer | undefined> {
  const id = normalizePhone(phone);
  if (!id) return undefined;
  const direct = await db.customers.get(id);
  if (direct) return direct;

  const targetCanon = canonicalPhoneDigits(phone);
  if (targetCanon.length < 7 || typeof db.customers.toArray !== 'function') return undefined;

  const all = await db.customers.toArray();
  return all.find((row) => canonicalPhoneDigits(row.phone || row.id) === targetCanon);
}

export function getCustomer(phone: string | undefined): Promise<Customer | undefined> {
  return findCustomerByCanonicalPhone(phone);
}

/** Port of upsertCustomerRecord — earns points on the paid total, minus what was redeemed. */
export async function upsertCustomer(
  customer: { phone?: string; name?: string; address?: string } | undefined,
  saleTotal: number,
  redeemedPoints = 0,
): Promise<void> {
  const normalized = normalizePhone(customer?.phone);
  if (!normalized) return;

  const existing = await findCustomerByCanonicalPhone(normalized);
  const recordId = existing?.id || normalized;
  const recordPhone = existing?.phone || normalized;
  const earned = Math.floor((Number(saleTotal) || 0) / LOYALTY_EARN_RATE);
  const now = new Date().toISOString();
  const nextAddress = String(customer?.address || '').trim() || existing?.address;

  await db.customers.put({
    ...(existing ?? {}),
    id: recordId,
    phone: recordPhone,
    name: String(customer?.name || '').trim() || existing?.name || '',
    ...(nextAddress ? { address: nextAddress } : {}),
    totalOrders: (existing?.totalOrders || 0) + 1,
    totalSpent: (existing?.totalSpent || 0) + (Number(saleTotal) || 0),
    loyaltyPoints: Math.max(0, (existing?.loyaltyPoints || 0) - (Number(redeemedPoints) || 0) + earned),
    lastVisit: now,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  });
}

/**
 * Claws back spent total and loyalty points when a sale receives a partial or full refund.
 * Call before updating `sale.refundedAmount` so the incremental net spend delta stays accurate.
 */
export async function adjustCustomerForRefund(sale: Sale, refundAmount: number): Promise<void> {
  const phone = saleCustomerPhone(sale);
  const amount = Number(refundAmount) || 0;
  if (!phone || amount <= 0) return;

  const existing = await findCustomerByCanonicalPhone(phone);
  if (!existing) return;

  const prevNet = Math.max(0, (Number(sale.total) || 0) - (Number(sale.refundedAmount) || 0));
  const nextNet = Math.max(0, prevNet - amount);
  const spentDelta = prevNet - nextNet;
  const pointsClawback = Math.max(
    0,
    Math.floor(prevNet / LOYALTY_EARN_RATE) - Math.floor(nextNet / LOYALTY_EARN_RATE),
  );

  await db.customers.put({
    ...existing,
    totalSpent: Math.max(0, roundAmount((existing.totalSpent || 0) - spentDelta)),
    loyaltyPoints: Math.max(0, (existing.loyaltyPoints || 0) - pointsClawback),
    updatedAt: new Date().toISOString(),
  });
}

/** Reverses a voided or re-opened sale's remaining spend, order count, and redeemed/earned points. */
export async function reverseCustomerSale(sale: Sale): Promise<void> {
  const phone = saleCustomerPhone(sale);
  if (!phone) return;

  const existing = await findCustomerByCanonicalPhone(phone);
  if (!existing) return;

  const remainingNet = Math.max(0, (Number(sale.total) || 0) - (Number(sale.refundedAmount) || 0));
  const remainingEarned = Math.floor(remainingNet / LOYALTY_EARN_RATE);
  const redeemed = Math.max(0, Number(sale.loyaltyRedeemPoints) || 0);

  await db.customers.put({
    ...existing,
    totalOrders: Math.max(0, (existing.totalOrders || 0) - 1),
    totalSpent: Math.max(0, roundAmount((existing.totalSpent || 0) - remainingNet)),
    loyaltyPoints: Math.max(0, (existing.loyaltyPoints || 0) - remainingEarned + redeemed),
    updatedAt: new Date().toISOString(),
  });
}

/**
 * Summarizes unique customers from a slice of sales (such as one closed shift),
 * deduplicated by normalized phone (or lowercased name for name-only orders).
 */
export function buildShiftCustomers(sales: Sale[]): ShiftCustomerRow[] {
  const byKey = new Map<string, ShiftCustomerRow>();
  const ordered = sales.filter(isActiveSale).sort((a, b) => (a.timestamp || '').localeCompare(b.timestamp || ''));

  for (const sale of ordered) {
    const phone = saleCustomerPhone(sale);
    const name = saleCustomerName(sale);
    const address = saleCustomerAddress(sale);
    if (!phone && !name) continue;

    const key = phone ? `p:${phone}` : `n:${name.toLowerCase()}`;
    const netOrder = Math.max(0, roundAmount((Number(sale.total) || 0) - (Number(sale.refundedAmount) || 0)));
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, {
        key,
        name: name || (phone ? 'Customer' : ''),
        phone: phone || '',
        address,
        orderCount: 1,
        totalSpent: netOrder,
        lastOrderAt: sale.timestamp || '',
      });
    } else {
      if (name) prev.name = name;
      if (address) prev.address = address;
      prev.orderCount += 1;
      prev.totalSpent = roundAmount(prev.totalSpent + netOrder);
      if ((sale.timestamp || '') > prev.lastOrderAt) prev.lastOrderAt = sale.timestamp || '';
    }
  }

  return [...byKey.values()].sort(
    (a, b) => b.totalSpent - a.totalSpent || b.orderCount - a.orderCount || a.name.localeCompare(b.name),
  );
}

/**
 * Rebuilds missing or incomplete Customer CRM records from all saved/synced sales across shifts.
 * Preserves custom edited customer names and existing higher loyalty balances without touching zero-sale profiles.
 */
export async function reconcileCustomersFromSales(): Promise<number> {
  const [sales, existingRows] = await Promise.all([db.sales.toArray(), db.customers.toArray()]);
  if (!sales.length) return 0;

  const existingByPhone = new Map<string, Customer>();
  for (const row of existingRows) {
    const norm = normalizePhone(row.phone || row.id);
    if (!norm) continue;
    if (!existingByPhone.has(norm) || row.id === norm) {
      existingByPhone.set(norm, row);
    }
  }

  const aggByPhone = new Map<
    string,
    {
      name: string;
      totalOrders: number;
      totalSpent: number;
      computedPoints: number;
      firstVisit: string;
      lastVisit: string;
    }
  >();

  const chronological = sales.filter(isActiveSale).sort((a, b) => (a.timestamp || '').localeCompare(b.timestamp || ''));
  for (const sale of chronological) {
    const phone = saleCustomerPhone(sale);
    if (!phone) continue;
    const name = saleCustomerName(sale);
    const netSale = Math.max(0, roundAmount((Number(sale.total) || 0) - (Number(sale.refundedAmount) || 0)));
    const earned = Math.floor(netSale / LOYALTY_EARN_RATE);
    const redeemed = Math.max(0, Number(sale.loyaltyRedeemPoints) || 0);
    const stamp = sale.timestamp || new Date().toISOString();

    const prev = aggByPhone.get(phone);
    if (!prev) {
      aggByPhone.set(phone, {
        name,
        totalOrders: 1,
        totalSpent: netSale,
        computedPoints: Math.max(0, earned - redeemed),
        firstVisit: stamp,
        lastVisit: stamp,
      });
    } else {
      if (name) prev.name = name;
      prev.totalOrders += 1;
      prev.totalSpent = roundAmount(prev.totalSpent + netSale);
      prev.computedPoints = Math.max(0, prev.computedPoints - redeemed + earned);
      if (stamp < prev.firstVisit) prev.firstVisit = stamp;
      if (stamp > prev.lastVisit) prev.lastVisit = stamp;
    }
  }

  const now = new Date().toISOString();
  let updatedCount = 0;

  for (const [phone, agg] of aggByPhone) {
    const existing = existingByPhone.get(phone);
    const nextName = existing?.name?.trim() || agg.name || '';
    const nextSpent = agg.totalSpent;
    const nextOrders = agg.totalOrders;
    const nextPoints =
      existing !== undefined
        ? Math.max(Number(existing.loyaltyPoints) || 0, agg.computedPoints)
        : agg.computedPoints;

    if (
      existing &&
      existing.id === phone &&
      existing.phone === phone &&
      (existing.name || '') === nextName &&
      (existing.totalOrders || 0) === nextOrders &&
      Math.abs((existing.totalSpent || 0) - nextSpent) <= 0.01 &&
      (existing.loyaltyPoints || 0) === nextPoints
    ) {
      continue;
    }

    await db.customers.put({
      ...(existing ?? {}),
      id: phone,
      phone,
      name: nextName,
      totalOrders: nextOrders,
      totalSpent: nextSpent,
      loyaltyPoints: nextPoints,
      lastVisit: existing?.lastVisit && existing.lastVisit > agg.lastVisit ? existing.lastVisit : agg.lastVisit,
      createdAt: existing?.createdAt || agg.firstVisit || now,
      updatedAt: now,
    });
    updatedCount++;
  }

  return updatedCount;
}

/** Searches saved and phone-synced customers by name, phone digits, or address for instant cart autofill. */
export function searchCustomerSuggestions(
  customers: readonly Customer[],
  rawQuery: string,
  mode: 'name' | 'phone' = 'name',
  limit = 6,
): Customer[] {
  const query = String(rawQuery || '').trim();
  if (!query || limit <= 0) return [];

  const qLower = query.toLowerCase();
  const queryDigits = query.replace(/\D/g, '');
  const queryCanon = canonicalPhoneDigits(query);

  if (mode === 'phone' && queryDigits.length < 3) {
    return [];
  }

  const scored: Array<{ customer: Customer; score: number }> = [];
  for (const customer of customers) {
    const phone = String(customer.phone || customer.id || '').trim();
    if (!phone) continue;

    let score = 0;
    if (mode === 'phone') {
      const custDigits = phone.replace(/\D/g, '');
      const custCanon = canonicalPhoneDigits(phone);
      if (queryCanon.length >= 7 && (custCanon === queryCanon || custDigits === queryDigits)) {
        score = 100;
      } else if (
        custDigits.startsWith(queryDigits) ||
        (queryCanon.length >= 2 && custCanon.startsWith(queryCanon))
      ) {
        score = 85;
      } else if (phonesMatchQuery(phone, query, 3)) {
        score = 65;
      }
    } else {
      const nameLower = String(customer.name || '').trim().toLowerCase();
      const addressLower = String(customer.address || '').trim().toLowerCase();
      const words = nameLower ? nameLower.split(/\s+/).filter(Boolean) : [];

      if (nameLower && nameLower === qLower) {
        score = 100;
      } else if (nameLower && nameLower.startsWith(qLower)) {
        score = 90;
      } else if (words.some((w) => w.startsWith(qLower))) {
        score = 80;
      } else if (queryDigits.length >= 3 && phonesMatchQuery(phone, query, 3)) {
        score = 70;
      } else if (nameLower && nameLower.includes(qLower)) {
        score = 65;
      } else if (qLower.length >= 3 && addressLower && addressLower.includes(qLower)) {
        score = 45;
      }
    }

    if (score > 0) {
      scored.push({ customer, score });
    }
  }

  return scored
    .sort(
      (a, b) =>
        b.score - a.score ||
        (b.customer.totalOrders || 0) - (a.customer.totalOrders || 0) ||
        (b.customer.lastVisit || '').localeCompare(a.customer.lastVisit || '') ||
        (a.customer.name || a.customer.phone).localeCompare(b.customer.name || b.customer.phone),
    )
    .slice(0, limit)
    .map((entry) => entry.customer);
}

/** Builds updated cart customer details when selecting an autocomplete suggestion. */
export function applyCustomerSuggestion(
  current: CustomerInfo,
  selected: Customer,
  _orderType?: OrderType,
): CustomerInfo {
  const nextPhone = String(selected.phone || selected.id || '').trim();
  const nextName = String(selected.name || '').trim() || String(current.name || '').trim();
  const nextAddress = String(selected.address || '').trim();

  return {
    ...(nextPhone ? { phone: nextPhone } : {}),
    ...(nextName ? { name: nextName } : {}),
    ...(nextAddress ? { address: nextAddress } : {}),
  };
}

/** Returns true when the cart customer already matches the candidate by phone and name. */
export function isCustomerAlreadySelected(current: CustomerInfo, candidate: Customer): boolean {
  const currentCanon = canonicalPhoneDigits(current.phone);
  const candidateCanon = canonicalPhoneDigits(candidate.phone || candidate.id);
  if (currentCanon.length < 5 || currentCanon !== candidateCanon) return false;
  return (current.name || '').trim().toLowerCase() === (candidate.name || '').trim().toLowerCase();
}
