import { db } from './db';
import { logAudit } from './audit';
import { pushSetting } from './sync';
import type { UserRole } from './db/types';
import type { MenuCardEntry } from './variants';

/** Stored in `db.settings` & `tableOrders/setting_posFavoriteCards` — never synced to public `/categories` or `/menu`. */
export const POS_FAVORITES_SETTING_KEY = 'posFavoriteCards';

/** Returns true when the signed-in role can add, remove, or reorder POS favorites. */
export function canManageFavorites(role?: UserRole): boolean {
  return role === 'OWNER' || role === 'MANAGER';
}

/** Stable identifier for either a bound variant card (`group:<id>`) or a single dish/deal (`item:<id>`). */
export function cardFavoriteKey(entry: MenuCardEntry): string {
  return entry.kind === 'group' ? `group:${entry.groupId}` : `item:${entry.item.id}`;
}

/** Parses, trims, and deduplicates persisted favorite keys while preserving custom order. */
export function parseFavoriteKeys(raw: unknown): string[] {
  let candidates: unknown[] = [];
  if (Array.isArray(raw)) {
    candidates = raw;
  } else if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) candidates = parsed;
    } catch {
      return [];
    }
  } else {
    return [];
  }

  const seen = new Set<string>();
  const clean: string[] = [];
  for (const item of candidates) {
    if (typeof item !== 'string') continue;
    const key = item.trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    clean.push(key);
  }
  return clean;
}

/** Resolves live `MenuCardEntry` items matching `keys` in exact custom order, skipping missing/deleted dishes. */
export function resolveFavoriteEntries(cards: MenuCardEntry[], keys: readonly string[]): MenuCardEntry[] {
  const byKey = new Map<string, MenuCardEntry>();
  for (const entry of cards) {
    byKey.set(cardFavoriteKey(entry), entry);
  }
  const resolved: MenuCardEntry[] = [];
  const seen = new Set<string>();
  for (const key of keys) {
    if (seen.has(key)) continue;
    const match = byKey.get(key);
    if (!match) continue;
    seen.add(key);
    resolved.push(match);
  }
  return resolved;
}

/** Toggles `key` inside `keys`, appending new items at the end cleanly. */
export function toggleFavoriteKey(keys: readonly string[], key: string): string[] {
  const cleanKey = key.trim();
  if (!cleanKey) return [...keys];
  if (keys.includes(cleanKey)) {
    return keys.filter((k) => k !== cleanKey);
  }
  return [...keys, cleanKey];
}

/** Moves `key` one slot up or down within `keys` for custom ordering. */
export function moveFavoriteKey(
  keys: readonly string[],
  key: string,
  direction: 'up' | 'down',
): string[] {
  const idx = keys.indexOf(key);
  if (idx === -1) return [...keys];
  const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
  if (targetIdx < 0 || targetIdx >= keys.length) return [...keys];
  const next = [...keys];
  const [moved] = next.splice(idx, 1);
  next.splice(targetIdx, 0, moved);
  return next;
}

/** Removes keys that no longer map to a live dish, deal, or variant card while keeping order. */
export function pruneFavoriteKeys(keys: readonly string[], cards: MenuCardEntry[]): string[] {
  const valid = new Set(cards.map(cardFavoriteKey));
  const seen = new Set<string>();
  const pruned: string[] = [];
  for (const key of keys) {
    if (!valid.has(key) || seen.has(key)) continue;
    seen.add(key);
    pruned.push(key);
  }
  return pruned;
}

/** Reads POS favorites from local IndexedDB. */
export async function getFavoriteKeys(): Promise<string[]> {
  const row = await db.settings.get(POS_FAVORITES_SETTING_KEY);
  return parseFavoriteKeys(row?.value);
}

/**
 * Persists POS favorites locally, triggers POS-only Firestore sync (`tableOrders/setting_posFavoriteCards`),
 * and writes an audit entry without touching public `/categories` or `/menu`.
 */
export async function saveFavoriteKeys(
  keys: readonly string[],
  username: string,
  liveCards?: MenuCardEntry[],
): Promise<string[]> {
  const normalized = parseFavoriteKeys(keys);
  const nextKeys = liveCards ? pruneFavoriteKeys(normalized, liveCards) : normalized;
  await db.settings.put({ key: POS_FAVORITES_SETTING_KEY, value: nextKeys });
  void pushSetting(POS_FAVORITES_SETTING_KEY);
  await logAudit('FAVORITES_UPDATED', `${nextKeys.length} POS favorite items saved`, username);
  return nextKeys;
}
