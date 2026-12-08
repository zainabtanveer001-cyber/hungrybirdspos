import type { Sale } from './db/types';

export type OrderSearchMode = 'all' | 'order' | 'phone';

/** Returns true when a sale contributes to active revenue, drawer cash, COGS, and CRM spend. */
export function isActiveSale(sale: Pick<Sale, 'voided'> | undefined | null): boolean {
  return Boolean(sale && !sale.voided);
}

/** Resolves the immutable human-readable bill code (`HBR-...`) consistently across devices. */
export function getSaleOrderNumber(sale: Pick<Sale, 'id' | 'localId' | 'orderNumber'>): string {
  const stamped = typeof sale.orderNumber === 'string' ? sale.orderNumber.trim() : '';
  if (stamped) return stamped;
  if (sale.localId != null && Number.isFinite(Number(sale.localId)) && Number(sale.localId) > 0) {
    return `HBR-${Number(sale.localId)}`;
  }
  if (sale.id != null && Number.isFinite(Number(sale.id)) && Number(sale.id) > 0) {
    return `HBR-${Number(sale.id)}`;
  }
  return '';
}

/** Extracts all numeric order identifiers associated with a sale (`id`, `localId`, digits of `orderNumber`). */
export function getSaleNumericIds(sale: Pick<Sale, 'id' | 'localId' | 'orderNumber'>): string[] {
  const ids = new Set<string>();
  if (sale.id != null && Number.isFinite(Number(sale.id))) ids.add(String(Number(sale.id)));
  if (sale.localId != null && Number.isFinite(Number(sale.localId))) ids.add(String(Number(sale.localId)));
  if (sale.orderNumber) {
    const digits = sale.orderNumber.replace(/\D/g, '');
    if (digits) ids.add(String(Number(digits)));
  }
  return [...ids];
}

/**
 * Normalizes a phone string into its canonical digit core so `03092612601`, `0309-2612601`,
 * `0309 261 2601`, `+92 309 2612601`, and `00923092612601` all share the same core digits.
 */
export function canonicalPhoneDigits(phone: string | undefined): string {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0092') && digits.length >= 13) return digits.slice(4);
  if (digits.startsWith('92') && digits.length >= 11) return digits.slice(2);
  if (digits.startsWith('0') && digits.length >= 10) return digits.slice(1);
  return digits;
}

/** Matches a stored phone against a user search query using raw digits and canonical prefix normalization. */
export function phonesMatchQuery(
  storedPhone: string | undefined,
  rawQuery: string,
  minDigits = 3,
): boolean {
  const rawDigits = String(rawQuery || '').replace(/\D/g, '');
  if (rawDigits.length < minDigits) return false;

  const storedDigits = String(storedPhone || '').replace(/\D/g, '');
  if (!storedDigits) return false;
  if (storedDigits.includes(rawDigits)) return true;

  const storedCanon = canonicalPhoneDigits(storedPhone);
  const queryCanon = canonicalPhoneDigits(rawQuery);
  if (queryCanon.length >= minDigits && storedCanon.includes(queryCanon)) return true;

  if (rawDigits.startsWith('0') && rawDigits.length >= Math.max(3, minDigits)) {
    const withoutLeadingZero = rawDigits.slice(1);
    if (withoutLeadingZero && storedCanon.startsWith(withoutLeadingZero)) return true;
  }
  return false;
}

/** Strips formatting prefixes (`Bill #`, `Order #`, `HBR-`, spaces) from an order number query. */
export function normalizeOrderQuery(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/^(?:bill|order)\s*/i, '')
    .replace(/^#+/, '')
    .trim()
    .replace(/^hbr[-\s]?/i, '')
    .trim();
}

function scoreOrderMatch(sale: Sale, rawLower: string, strippedOrder: string): number {
  if (!strippedOrder) return 0;
  const numericIds = getSaleNumericIds(sale);
  if (numericIds.includes(strippedOrder)) return 100;

  const fullCode = getSaleOrderNumber(sale).toLowerCase();
  const compactRaw = rawLower.replace(/^[#]/, '').trim();
  const cloudId = String(sale.cloudId || '').toLowerCase();
  const onlineOrderId = String(sale.onlineOrderId || '').toLowerCase();

  if (
    (fullCode && (fullCode === compactRaw || fullCode === `hbr-${strippedOrder}`)) ||
    (onlineOrderId && (onlineOrderId === compactRaw || onlineOrderId === strippedOrder)) ||
    (cloudId && cloudId === compactRaw)
  ) {
    return 95;
  }

  if (
    numericIds.some((id) => id.includes(strippedOrder)) ||
    (fullCode && fullCode.includes(strippedOrder)) ||
    (onlineOrderId && onlineOrderId.includes(strippedOrder)) ||
    (cloudId && cloudId.includes(compactRaw))
  ) {
    return 70;
  }
  return 0;
}

function scorePhoneMatch(sale: Sale, rawQuery: string, minDigits: number): number {
  const phones = [sale.customer?.phone, sale.deliveryInfo?.phone].filter(Boolean) as string[];
  if (!phones.length) return 0;
  const queryCanon = canonicalPhoneDigits(rawQuery);
  const rawDigits = String(rawQuery || '').replace(/\D/g, '');

  for (const phone of phones) {
    const storedCanon = canonicalPhoneDigits(phone);
    const storedDigits = String(phone).replace(/\D/g, '');
    if (rawDigits.length >= 7 && ((queryCanon && storedCanon === queryCanon) || storedDigits === rawDigits)) {
      return 90;
    }
  }
  if (phones.some((phone) => phonesMatchQuery(phone, rawQuery, minDigits))) {
    return 65;
  }
  return 0;
}

function scoreGeneralTextMatch(sale: Sale, rawLower: string): number {
  const fields = [
    sale.customer?.name,
    sale.deliveryInfo?.name,
    sale.deliveryInfo?.address,
    sale.serverUser,
    sale.shiftId,
    (sale.items || []).map((i) => i.name).join(' '),
  ];
  return fields.some((value) => String(value || '').toLowerCase().includes(rawLower)) ? 50 : 0;
}

/**
 * Searches all stored sales regardless of age or terminal by order number (`#HBR-42`, `42`),
 * customer phone (`03092612601`, `+92 309-2612601`), or text, ranking exact hits first.
 */
export function searchSales(
  sales: readonly Sale[],
  rawQuery: string,
  mode: OrderSearchMode = 'all',
): Sale[] {
  const trimmed = String(rawQuery || '').trim();
  const byNewest = (a: Sale, b: Sale) => (b.timestamp || '').localeCompare(a.timestamp || '');
  if (!trimmed) return [...sales].sort(byNewest);

  const rawLower = trimmed.toLowerCase();
  const strippedOrder = normalizeOrderQuery(trimmed);
  const phoneMinDigits = mode === 'phone' ? 2 : 3;

  const scored: Array<{ sale: Sale; score: number }> = [];
  for (const sale of sales) {
    let best = 0;
    if (mode === 'all' || mode === 'order') {
      best = Math.max(best, scoreOrderMatch(sale, rawLower, strippedOrder));
    }
    if (mode === 'all' || mode === 'phone') {
      best = Math.max(best, scorePhoneMatch(sale, trimmed, phoneMinDigits));
    }
    if (mode === 'all') {
      best = Math.max(best, scoreGeneralTextMatch(sale, rawLower));
    }
    if (best > 0) scored.push({ sale, score: best });
  }

  return scored
    .sort((a, b) => b.score - a.score || byNewest(a.sale, b.sale))
    .map((entry) => entry.sale);
}
