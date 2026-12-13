import { db } from './db';
import { normalizePhone } from './customers';
import { canonicalPhoneDigits } from './orderSearch';
import type { Customer, UserRole } from './db/types';

export interface ExternalContactInput {
  name?: string;
  phones: string[];
  address?: string;
  googleResourceName?: string;
  googleEtag?: string;
  updatedAt?: string;
}

export interface ContactImportSummary {
  added: number;
  updated: number;
  skipped: number;
  total: number;
}

/** Only Owner and Manager can connect Google Contacts, sync phone contacts, or import files. */
export function canManageContactsSync(role: UserRole | undefined): boolean {
  return role === 'OWNER' || role === 'MANAGER';
}

function validTimestampMs(value: string | undefined): number {
  if (!value) return 0;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? 0 : ms;
}

/**
 * Normalizes a phone number into the POS CRM format (`03001234567` for Pakistani numbers
 * saved as `+92 300 1234567` / `0092...`, or 5–15 digit international numbers).
 */
export function formatPosCustomerPhone(raw: string | undefined): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';

  if (digits.startsWith('0092') && digits.length >= 13 && digits.length <= 15) {
    const rest = digits.slice(4);
    if (rest.startsWith('0') && /^\d{10,11}$/.test(rest)) return rest;
    if (/^\d{9,11}$/.test(rest)) return `0${rest}`;
  }

  if (digits.startsWith('92') && digits.length >= 11 && digits.length <= 14) {
    const rest = digits.slice(2);
    if (rest.startsWith('0') && /^\d{10,11}$/.test(rest)) return rest;
    if (/^\d{9,11}$/.test(rest)) return `0${rest}`;
  }

  return normalizePhone(digits);
}

/**
 * Formats a POS phone into international `+923xxxxxxxxx` form for Google Contacts / vCard
 * so Android/iPhone Caller ID and WhatsApp resolve contacts cleanly.
 */
export function toGooglePhoneFormat(raw: string | undefined): string {
  const trimmed = String(raw || '').trim();
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 5) return '';

  if (digits.startsWith('00920') && digits.length >= 14) return `+92${digits.slice(5)}`;
  if (digits.startsWith('00')) return `+${digits.slice(2)}`;
  if (digits.startsWith('920') && digits.length >= 12) return `+92${digits.slice(3)}`;
  if (digits.startsWith('92') && digits.length >= 11 && digits.length <= 13) return `+${digits}`;
  if (digits.startsWith('0') && (digits.length === 10 || digits.length === 11)) {
    return `+92${digits.slice(1)}`;
  }
  return trimmed.startsWith('+') ? `+${digits}` : digits;
}

/** Picks the phone most likely to match an existing POS customer, otherwise the first valid number. */
export function pickBestContactPhone(
  phones: readonly string[],
  existingByCanonical?: Map<string, Customer>,
): string {
  let fallback = '';
  for (const raw of phones) {
    const formatted = formatPosCustomerPhone(raw);
    if (!formatted) continue;
    const canon = canonicalPhoneDigits(formatted);
    if (canon.length >= 5 && existingByCanonical?.has(canon)) {
      return existingByCanonical.get(canon)!.id;
    }
    if (!fallback) fallback = formatted;
  }
  return fallback;
}

function isPhonePlaceholderName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return true;
  if (/^unnamed customer$/i.test(trimmed) || /^customer$/i.test(trimmed)) return true;
  return /^\+?\d[\d\s\-()]{4,}$/.test(trimmed);
}

/**
 * Non-destructively merges a phone/Google/vCard contact into an existing POS CRM profile.
 * Never lowers order counts, spend totals, loyalty points, or timestamps.
 */
export function mergeExternalContactIntoCustomer(
  existing: Customer | undefined,
  contact: ExternalContactInput,
  source: 'GOOGLE' | 'VCARD',
  nowIso = new Date().toISOString(),
): { customer: Customer; status: 'added' | 'updated' | 'unchanged' } | null {
  const incomingName = String(contact.name || '').trim();
  const incomingAddress = String(contact.address || '').trim();
  const incomingRes = String(contact.googleResourceName || '').trim() || undefined;
  const incomingEtag = String(contact.googleEtag || '').trim() || undefined;

  if (!existing) {
    const id = pickBestContactPhone(contact.phones);
    if (!id) return null;
    const cleanName = isPhonePlaceholderName(incomingName) ? '' : incomingName;
    return {
      status: 'added',
      customer: {
        id,
        phone: id,
        name: cleanName,
        ...(incomingAddress ? { address: incomingAddress } : {}),
        totalOrders: 0,
        totalSpent: 0,
        loyaltyPoints: 0,
        source,
        ...(incomingRes ? { googleResourceName: incomingRes } : {}),
        ...(incomingEtag ? { googleEtag: incomingEtag } : {}),
        createdAt: nowIso,
        updatedAt: contact.updatedAt && validTimestampMs(contact.updatedAt) ? contact.updatedAt : nowIso,
      },
    };
  }

  const existingRealName = isPhonePlaceholderName(existing.name || '') ? '' : (existing.name || '').trim();
  const incomingIsRealName = Boolean(incomingName) && !isPhonePlaceholderName(incomingName);
  const existingMs = validTimestampMs(existing.updatedAt);
  const incomingMs = validTimestampMs(contact.updatedAt);

  let nextName = existing.name || '';
  if (!existingRealName && incomingIsRealName) {
    nextName = incomingName;
  } else if (
    existingRealName &&
    incomingIsRealName &&
    incomingName !== existingRealName &&
    incomingMs > 0 &&
    incomingMs > existingMs
  ) {
    nextName = incomingName;
  }

  const existingAddr = (existing.address || '').trim();
  let nextAddress = existingAddr || undefined;
  if (!existingAddr && incomingAddress) {
    nextAddress = incomingAddress;
  } else if (
    existingAddr &&
    incomingAddress &&
    incomingAddress !== existingAddr &&
    incomingMs > 0 &&
    incomingMs > existingMs
  ) {
    nextAddress = incomingAddress;
  }

  const nextRes = incomingRes || existing.googleResourceName;
  const nextEtag = incomingEtag || existing.googleEtag;
  const nextSource = existing.source || (existing.totalOrders > 0 ? 'POS' : source);

  const changed =
    nextName !== (existing.name || '') ||
    (nextAddress || '') !== existingAddr ||
    (nextRes || '') !== (existing.googleResourceName || '') ||
    (nextEtag || '') !== (existing.googleEtag || '') ||
    nextSource !== existing.source;

  if (!changed) {
    return { status: 'unchanged', customer: existing };
  }

  return {
    status: 'updated',
    customer: {
      ...existing,
      name: nextName,
      ...(nextAddress ? { address: nextAddress } : {}),
      ...(nextRes ? { googleResourceName: nextRes } : {}),
      ...(nextEtag ? { googleEtag: nextEtag } : {}),
      ...(nextSource ? { source: nextSource } : {}),
      updatedAt: nowIso,
    },
  };
}

/** Batch-imports contacts inside a single Dexie transaction without duplicating canonical phone numbers. */
export async function importPhoneContactsToDb(
  contacts: readonly ExternalContactInput[],
  source: 'GOOGLE' | 'VCARD',
): Promise<ContactImportSummary> {
  let added = 0;
  let updated = 0;
  let skipped = 0;

  await db.transaction('rw', db.customers, async () => {
    const existingRows = typeof db.customers.toArray === 'function' ? await db.customers.toArray() : [];
    const byId = new Map<string, Customer>();
    const byCanonical = new Map<string, Customer>();

    for (const row of existingRows) {
      byId.set(row.id, row);
      const canon = canonicalPhoneDigits(row.phone || row.id);
      if (canon.length >= 5 && (!byCanonical.has(canon) || row.id === formatPosCustomerPhone(row.phone))) {
        byCanonical.set(canon, row);
      }
    }

    const nowIso = new Date().toISOString();
    for (const contact of contacts) {
      const targetId = pickBestContactPhone(contact.phones, byCanonical);
      if (!targetId) {
        skipped++;
        continue;
      }

      const canon = canonicalPhoneDigits(targetId);
      const existing = byId.get(targetId) ?? (canon ? byCanonical.get(canon) : undefined);
      const merged = mergeExternalContactIntoCustomer(
        existing,
        { ...contact, phones: existing ? [existing.phone, ...contact.phones] : [targetId, ...contact.phones] },
        source,
        nowIso,
      );

      if (!merged) {
        skipped++;
        continue;
      }

      if (merged.status === 'unchanged') {
        skipped++;
        continue;
      }

      await db.customers.put(merged.customer);
      byId.set(merged.customer.id, merged.customer);
      if (canon.length >= 5) byCanonical.set(canon, merged.customer);
      if (merged.status === 'added') added++;
      else updated++;
    }
  });

  return { added, updated, skipped, total: contacts.length };
}

function escapeVcfValue(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function unescapeVcfValue(value: string): string {
  return value
    .replace(/\\n/gi, ', ')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

function decodeQuotedPrintableUtf8(raw: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(raw.slice(i + 1, i + 3))) {
      bytes.push(Number.parseInt(raw.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(raw.charCodeAt(i));
    }
  }
  try {
    return new TextDecoder('utf-8').decode(new Uint8Array(bytes));
  } catch {
    return raw;
  }
}

/** Exports customers to standard RFC 2426 vCard 3.0 (.vcf) compatible with Android, iPhone, and Google Contacts. */
export function exportCustomersToVcf(
  customers: readonly Customer[],
  categoryLabel = 'Hungry Birds Customers',
): string {
  const cards: string[] = [];
  const safeLabel = escapeVcfValue(categoryLabel.trim() || 'Hungry Birds Customers');

  for (const customer of customers) {
    const intlPhone = toGooglePhoneFormat(customer.phone || customer.id);
    if (!intlPhone) continue;

    const displayName = (customer.name || '').trim() || customer.phone || intlPhone;
    const escapedName = escapeVcfValue(displayName);
    const lines = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      `FN:${escapedName}`,
      `N:${escapedName};;;;`,
      `TEL;TYPE=CELL:${intlPhone}`,
      `CATEGORIES:${safeLabel}`,
    ];
    if (customer.address?.trim()) {
      lines.push(`ADR;TYPE=HOME:;;${escapeVcfValue(customer.address.trim())};;;;`);
    }
    const orders = Number(customer.totalOrders) || 0;
    const points = Number(customer.loyaltyPoints) || 0;
    if (orders > 0 || points > 0) {
      lines.push(`NOTE:${escapeVcfValue(`Hungry Birds POS customer · ${orders} orders · ${points} loyalty pts`)}`);
    }
    lines.push('END:VCARD');
    cards.push(lines.join('\r\n'));
  }

  return cards.join('\r\n');
}

function unfoldVcfLines(raw: string): string[] {
  const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  const out: string[] = [];

  for (const line of lines) {
    if (!out.length) {
      out.push(line);
      continue;
    }
    const prev = out[out.length - 1];
    if (/QUOTED-PRINTABLE/i.test(prev) && prev.endsWith('=')) {
      out[out.length - 1] = prev.slice(0, -1) + line;
    } else if (/^[ \t]/.test(line)) {
      out[out.length - 1] = prev + line.slice(1);
    } else {
      out.push(line);
    }
  }
  return out;
}

function parseVcfStructField(rawValue: string): string {
  return rawValue
    .split(';')
    .map((part) => unescapeVcfValue(part))
    .filter(Boolean)
    .join(', ');
}

function parseVcfNameField(rawValue: string): string {
  const parts = rawValue.split(';').map((part) => unescapeVcfValue(part));
  // vCard N format: Family;Given;Additional;Prefix;Suffix
  const [family = '', given = '', middle = '', prefix = '', suffix = ''] = parts;
  return [prefix, given, middle, family, suffix].filter(Boolean).join(' ').trim();
}

/** Parses vCard 2.1 / 3.0 / 4.0 `.vcf` files from Android, iOS, or Google Contacts. */
export function parseVcfContacts(text: string): ExternalContactInput[] {
  const lines = unfoldVcfLines(text.replace(/^\uFEFF/, ''));
  const contacts: ExternalContactInput[] = [];
  let current: { name: string; fallbackName: string; phones: string[]; address: string; rev?: string } | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (/^BEGIN:VCARD$/i.test(trimmed)) {
      current = { name: '', fallbackName: '', phones: [], address: '' };
      continue;
    }
    if (/^END:VCARD$/i.test(trimmed)) {
      if (current && current.phones.length > 0) {
        contacts.push({
          name: current.name || current.fallbackName,
          phones: current.phones,
          ...(current.address ? { address: current.address } : {}),
          ...(current.rev ? { updatedAt: current.rev } : {}),
        });
      }
      current = null;
      continue;
    }
    if (!current) continue;

    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) continue;

    const rawHeader = line.slice(0, colonIdx);
    const rawValue = line.slice(colonIdx + 1);
    const [rawProp, ...paramParts] = rawHeader.split(';');
    const prop = rawProp.replace(/^[^.]+\./, '').trim().toUpperCase();
    const isQp = paramParts.some((p) => /QUOTED-PRINTABLE/i.test(p));
    const decodedValue = isQp ? decodeQuotedPrintableUtf8(rawValue) : rawValue;

    if (prop === 'FN') {
      const val = unescapeVcfValue(decodedValue);
      if (val) current.name = val;
    } else if (prop === 'N') {
      const val = parseVcfNameField(decodedValue);
      if (val && !current.fallbackName) current.fallbackName = val;
    } else if (prop === 'ORG') {
      const val = parseVcfStructField(decodedValue);
      if (val && !current.fallbackName) current.fallbackName = val;
    } else if (prop === 'TEL') {
      const cleaned = unescapeVcfValue(decodedValue).replace(/^tel:/i, '').trim();
      if (cleaned) current.phones.push(cleaned);
    } else if (prop === 'ADR' && !current.address) {
      const addr = parseVcfStructField(decodedValue);
      if (addr) current.address = addr;
    } else if (prop === 'REV' && !current.rev) {
      const ms = Date.parse(decodedValue.trim());
      if (!Number.isNaN(ms)) current.rev = new Date(ms).toISOString();
    }
  }

  return contacts;
}

/** RFC 4180 CSV parser supporting quoted fields, embedded commas, and multi-line notes/addresses. */
export function parseCsvRows(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** Parses Google Contacts CSV exports as well as Hungry Birds CRM CSV exports. */
export function parseGoogleContactsCsv(text: string): ExternalContactInput[] {
  const rows = parseCsvRows(text);
  if (rows.length < 2) return [];

  const headers = rows[0].map((h) => h.trim());
  const indexOfHeader = (...candidates: RegExp[]) =>
    headers.findIndex((h) => candidates.some((re) => re.test(h)));

  const nameIdx = indexOfHeader(/^name$/i, /^full\s*name$/i, /^display\s*name$/i);
  const firstIdx = indexOfHeader(/^first\s*name$/i, /^given\s*name$/i);
  const middleIdx = indexOfHeader(/^middle\s*name$/i, /^additional\s*name$/i);
  const lastIdx = indexOfHeader(/^last\s*name$/i, /^family\s*name$/i);
  const orgIdx = indexOfHeader(/^organization(\s*1)?\s*-?\s*name$/i, /^company$/i);
  const addrFormattedIdx = indexOfHeader(/^address\s*\d*\s*-\s*formatted$/i, /^address$/i);
  const addrStreetIdx = indexOfHeader(/^address\s*\d*\s*-\s*street$/i);
  const addrCityIdx = indexOfHeader(/^address\s*\d*\s*-\s*city$/i);

  const phoneIndices = headers
    .map((h, i) =>
      /^phone\s*\d*\s*-\s*value$/i.test(h) ||
      /^(phone|mobile|cell|tel|telephone|whatsapp|contact)(\s*\d+|\s*number)?$/i.test(h)
        ? i
        : -1,
    )
    .filter((i) => i >= 0);

  if (phoneIndices.length === 0) return [];

  const results: ExternalContactInput[] = [];
  for (let r = 1; r < rows.length; r++) {
    const cols = rows[r];
    if (!cols.some((c) => c.trim())) continue;

    const phones: string[] = [];
    for (const idx of phoneIndices) {
      const cell = (cols[idx] || '').trim();
      if (!cell) continue;
      for (const piece of cell.split(/\s*:::\s*/)) {
        const clean = piece.trim();
        if (clean) phones.push(clean);
      }
    }
    if (phones.length === 0) continue;

    const directName = nameIdx >= 0 ? (cols[nameIdx] || '').trim() : '';
    const joinedParts = [firstIdx, middleIdx, lastIdx]
      .filter((idx) => idx >= 0)
      .map((idx) => (cols[idx] || '').trim())
      .filter(Boolean)
      .join(' ');
    const orgName = orgIdx >= 0 ? (cols[orgIdx] || '').trim() : '';
    const name = directName || joinedParts || orgName;

    const formattedAddr = addrFormattedIdx >= 0 ? (cols[addrFormattedIdx] || '').replace(/\n+/g, ', ').trim() : '';
    const streetCityAddr = [addrStreetIdx, addrCityIdx]
      .filter((idx) => idx >= 0)
      .map((idx) => (cols[idx] || '').trim())
      .filter(Boolean)
      .join(', ');
    const address = formattedAddr || streetCityAddr;

    results.push({
      name,
      phones,
      ...(address ? { address } : {}),
    });
  }

  return results;
}

/** Auto-detects `.vcf` vs `.csv` contact import files cleanly. */
export function parseImportedContactsFile(filename: string, text: string): ExternalContactInput[] {
  const lower = filename.trim().toLowerCase();
  if (lower.endsWith('.vcf') || lower.endsWith('.vcard') || /^\s*BEGIN:VCARD/im.test(text)) {
    return parseVcfContacts(text);
  }
  return parseGoogleContactsCsv(text);
}
