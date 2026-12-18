import { db } from './db';
import { normalizeUsername } from './auth';
import { sha256 } from './crypto';
import { normalizePhone } from './customers';
import { mergeCustomerRecords } from './syncMap';
import type { User, UserRole } from './db/types';

export const BACKUP_FORMAT = 'hungrybirds-pos-backup';
export const BACKUP_VERSION = 1;

const ROLES: UserRole[] = ['OWNER', 'MANAGER', 'CASHIER', 'WAITER'];

export const PROTECTED_SETTING_KEYS = new Set([
  'ownerPinHash',
  'sync.snapshot',
  'sync.outbox',
  'sync.versions',
  'sync.watermarks',
  'sync.deviceId',
  'sync.localVoids',
  'sync.dirtyCollections',
  'googleContacts.syncState',
]);

const STRING_KEY_TABLES = new Set(['categories', 'menu', 'inventory', 'suppliers', 'customers', 'waiters']);

function finiteNonNegative(value: unknown, fallback = 0): number {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

/** Filters protected settings and malformed rows before writing an imported backup to IndexedDB. */
export function sanitizeTableRows(tableName: string, rows: Record<string, unknown>[]): Record<string, unknown>[] {
  if (tableName === 'settings') {
    return rows.filter(
      (row) => typeof row.key === 'string' && row.key.trim().length > 0 && !PROTECTED_SETTING_KEYS.has(row.key),
    );
  }
  const clean: Record<string, unknown>[] = [];
  for (const row of rows) {
    if (STRING_KEY_TABLES.has(tableName)) {
      if (typeof row.id !== 'string' || !row.id.trim()) continue;
    }
    if (tableName === 'menu') {
      clean.push({ ...row, price: finiteNonNegative(row.price) });
    } else if (tableName === 'inventory') {
      const next: Record<string, unknown> = {
        ...row,
        stock: finiteNonNegative(row.stock),
        cost: finiteNonNegative(row.cost),
      };
      const rawWarn = row.lowStockThreshold;
      const numWarn = Number(rawWarn);
      if (
        rawWarn !== undefined &&
        rawWarn !== null &&
        rawWarn !== '' &&
        Number.isFinite(numWarn) &&
        numWarn >= 0
      ) {
        next.lowStockThreshold = numWarn;
      } else {
        delete next.lowStockThreshold;
      }
      clean.push(next);
    } else if (tableName === 'sales') {
      clean.push({ ...row, total: finiteNonNegative(row.total) });
    } else if (tableName === 'expenses') {
      clean.push({ ...row, amount: finiteNonNegative(row.amount) });
    } else {
      clean.push(row);
    }
  }
  return clean;
}

interface LegacyStaff {
  username?: unknown;
  role?: unknown;
  active?: unknown;
}

export interface ParsedBackup {
  tables: Record<string, Record<string, unknown>[]>;
  /** Legacy rows keep the password in `password`; this app's own backups already hold `passwordHash`. */
  legacy: boolean;
  /** Staff profiles from Firestore — they have no password stored anywhere the POS can read. */
  firebaseStaff: LegacyStaff[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A file the owner picks is untrusted input: reject anything that is not a backup before touching the database. */
export function parseBackup(text: string): ParsedBackup {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('That file is not valid JSON.');
  }
  if (!isRecord(parsed) || parsed.format !== BACKUP_FORMAT) {
    throw new Error('That file is not a Hungry Birds POS backup.');
  }
  if (Number(parsed.version) > BACKUP_VERSION) {
    throw new Error('This backup was made by a newer version of the POS.');
  }
  if (!isRecord(parsed.tables)) throw new Error('The backup file contains no tables.');

  const tables: Record<string, Record<string, unknown>[]> = {};
  for (const [name, rows] of Object.entries(parsed.tables)) {
    if (!Array.isArray(rows)) continue;
    tables[name] = rows.filter(isRecord);
  }

  const firebaseStaff = Array.isArray(parsed.firebaseStaff)
    ? parsed.firebaseStaff.filter(isRecord)
    : [];

  return { tables, legacy: parsed.source === 'legacy', firebaseStaff };
}

/**
 * The legacy POS never loaded bcrypt, so `users.password` holds either plaintext
 * or an already-hashed value. Modern sign-in compares SHA-256 hex, so anything
 * else has to be translated — bcrypt cannot be verified without its library.
 */
export async function translateLegacyPassword(raw: unknown): Promise<{
  passwordHash?: string;
  note: string;
}> {
  const value = typeof raw === 'string' ? raw : '';
  if (!value) return { note: 'no password on file' };
  if (/^\$2[aby]\$/.test(value)) return { note: 'bcrypt password — set a new one' };
  if (/^[0-9a-f]{64}$/.test(value)) return { passwordHash: value, note: 'password kept' };
  return { passwordHash: await sha256(value), note: 'password kept' };
}

export interface ImportSummary {
  counts: Record<string, number>;
  skipped: string[];
  staff: { username: string; role: string; note: string }[];
}

/** Restores a backup in one transaction; existing rows with the same key are replaced. */
export async function importBackup(text: string, actor: string): Promise<ImportSummary> {
  const parsed = parseBackup(text);
  const known = new Set(db.tables.map((table) => table.name));
  // Never write a table this app does not declare, whatever the file claims.
  const names = Object.keys(parsed.tables).filter((name) => name !== 'users' && known.has(name));
  const skipped = Object.keys(parsed.tables).filter((name) => !known.has(name));

  const counts: Record<string, number> = {};
  const staff: ImportSummary['staff'] = [];

  const usersToWrite: Omit<User, 'id'>[] = [];
  for (const row of parsed.tables.users ?? []) {
    const username = normalizeUsername(String(row.username ?? ''));
    if (!username) continue;
    const role = ROLES.includes(row.role as UserRole) ? (row.role as UserRole) : 'WAITER';
    const { passwordHash, note } = parsed.legacy
      ? await translateLegacyPassword(row.password)
      : { passwordHash: typeof row.passwordHash === 'string' ? row.passwordHash : undefined, note: 'password kept' };
    usersToWrite.push({ username, role, active: row.active !== false, passwordHash });
    staff.push({ username, role, note });
  }
  for (const row of parsed.firebaseStaff) {
    const username = normalizeUsername(String(row.username ?? ''));
    // A local account already covers this person; do not overwrite its password with nothing.
    if (!username || usersToWrite.some((user) => user.username === username)) continue;
    const role = ROLES.includes(row.role as UserRole) ? (row.role as UserRole) : 'WAITER';
    usersToWrite.push({ username, role, active: row.active !== false });
    staff.push({ username, role, note: 'Firebase account — set a password' });
  }

  const tables = [...names, 'users'].map((name) => db.table(name));
  await db.transaction('rw', tables, async () => {
    for (const name of names) {
      const sanitized = sanitizeTableRows(name, parsed.tables[name]);
      if (!sanitized.length) continue;
      if (name === 'customers') {
        let importedCustomers = 0;
        for (const row of sanitized) {
          const normPhone = normalizePhone(String(row.phone ?? row.id ?? ''));
          const key = normPhone || String(row.id ?? '').trim();
          if (!key) continue;
          const existing = await db.customers.get(key);
          const merged = mergeCustomerRecords(existing, {
            ...(row as any),
            id: key,
            phone: normPhone || String(row.phone ?? key),
          });
          await db.customers.put(merged);
          importedCustomers++;
        }
        counts[name] = importedCustomers;
      } else if (name === 'sales') {
        let importedSales = 0;
        for (const row of sanitized as any[]) {
          const rawId = Number(row.id);
          const existing = Number.isInteger(rawId) && rawId > 0 ? await db.sales.get(rawId) : undefined;
          const sameSale =
            existing &&
            ((row.cloudId && existing.cloudId === row.cloudId) ||
              (row.timestamp && existing.timestamp === row.timestamp && Number(existing.total) === Number(row.total)));
          if (existing && !sameSale) {
            const { id: _dropId, ...rest } = row;
            await db.sales.add({
              ...rest,
              ...(Number.isInteger(rawId) && rawId > 0 ? { localId: rest.localId ?? rawId } : {}),
              ...(rest.orderNumber ? {} : Number.isInteger(rawId) && rawId > 0 ? { orderNumber: `HBR-${rawId}` } : {}),
            });
          } else {
            await db.sales.put(row);
          }
          importedSales++;
        }
        counts[name] = importedSales;
      } else {
        await db.table(name).bulkPut(sanitized);
        counts[name] = sanitized.length;
      }
    }
    for (const user of usersToWrite) {
      const existing = await db.users.where('username').equals(user.username).first();
      if (existing?.id) {
        // Keep the current password when the backup cannot supply a usable one.
        const patch = { role: user.role, active: user.active };
        await db.users.update(existing.id, user.passwordHash ? { ...patch, passwordHash: user.passwordHash } : patch);
        const note = user.passwordHash ? 'password kept' : 'password unchanged';
        if (!user.passwordHash) staff.find((s) => s.username === user.username)!.note = note;
      } else {
        await db.users.add(user);
      }
    }
    counts.users = usersToWrite.length;
  });

  await db.auditLogs.add({
    timestamp: new Date().toISOString(),
    action: 'DATA_IMPORTED',
    details: `Imported ${parsed.legacy ? 'legacy' : 'POS'} backup (${Object.entries(counts).map(([table, count]) => `${table}: ${count}`).join(', ')})`,
    user: actor,
  });

  return { counts, skipped, staff };
}

/** Full dump of this app's own database, omitting sensitive auth/PIN/sync secrets. */
export async function collectBackup(): Promise<string> {
  const tables: Record<string, unknown[]> = {};
  for (const table of db.tables) {
    const rows = await table.toArray();
    if (table.name === 'settings') {
      tables[table.name] = rows.filter((row: any) => !PROTECTED_SETTING_KEYS.has(String(row?.key ?? '')));
    } else if (table.name === 'users') {
      tables[table.name] = rows.map(({ passwordHash: _pw, ...rest }: any) => rest);
    } else {
      tables[table.name] = rows;
    }
  }
  return JSON.stringify(
    { format: BACKUP_FORMAT, version: BACKUP_VERSION, exportedAt: new Date().toISOString(), source: 'modern', tables },
    null,
    2,
  );
}
