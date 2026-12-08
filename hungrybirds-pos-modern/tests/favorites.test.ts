import { afterEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/lib/db';
import {
  canManageFavorites,
  cardFavoriteKey,
  getFavoriteKeys,
  moveFavoriteKey,
  parseFavoriteKeys,
  POS_FAVORITES_SETTING_KEY,
  pruneFavoriteKeys,
  resolveFavoriteEntries,
  saveFavoriteKeys,
  toggleFavoriteKey,
} from '../src/lib/favorites';
import { SYNCED_SETTING_KEYS } from '../src/lib/sync';
import { buildMenuCards } from '../src/lib/variants';
import type { MenuItem } from '../src/lib/db/types';

const SAMPLE_MENU: MenuItem[] = [
  { id: 'burger_1', categoryId: 'cat_burgers', name: 'Zinger Burger', price: 650 },
  { id: 'drink_1', categoryId: 'cat_drinks', name: 'Pepsi 500ml', price: 130 },
  {
    id: 'deal_1',
    categoryId: 'cat_deals',
    name: 'Combo Deal 1',
    price: 999,
    regularPrice: 1200,
    isDeal: true,
    dealItems: [{ menuItemId: 'burger_1', name: 'Zinger Burger', qty: 1 }],
  },
  {
    id: 'pizza_s',
    categoryId: 'cat_pizza',
    name: 'Tikka Pizza - Small',
    price: 700,
    variantGroupId: 'VGRP_TIKKA',
    variantGroupName: 'Tikka Pizza',
    variantLabel: 'Small',
    variantOrder: 0,
  },
  {
    id: 'pizza_l',
    categoryId: 'cat_pizza',
    name: 'Tikka Pizza - Large',
    price: 1500,
    variantGroupId: 'VGRP_TIKKA',
    variantGroupName: 'Tikka Pizza',
    variantLabel: 'Large',
    variantOrder: 1,
  },
];

describe('POS-only ★ Favorites helpers and persistence', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('restricts managing favorites to OWNER and MANAGER roles', () => {
    expect(canManageFavorites('OWNER')).toBe(true);
    expect(canManageFavorites('MANAGER')).toBe(true);
    expect(canManageFavorites('CASHIER')).toBe(false);
    expect(canManageFavorites('WAITER')).toBe(false);
    expect(canManageFavorites(undefined)).toBe(false);
  });

  it('generates distinct keys for standalone dishes/deals and bound variant groups', () => {
    const cards = buildMenuCards(SAMPLE_MENU);
    const keys = cards.map(cardFavoriteKey);
    expect(keys).toContain('item:burger_1');
    expect(keys).toContain('item:drink_1');
    expect(keys).toContain('item:deal_1');
    expect(keys).toContain('group:VGRP_TIKKA');
    expect(keys).not.toContain('item:pizza_s');
    expect(keys).not.toContain('item:pizza_l');
  });

  it('parses, deduplicates, toggles, reorders, and resolves cards in exact custom order', () => {
    expect(parseFavoriteKeys([' item:drink_1 ', '', 'item:drink_1', 'group:VGRP_TIKKA'])).toEqual([
      'item:drink_1',
      'group:VGRP_TIKKA',
    ]);
    expect(parseFavoriteKeys('["item:burger_1","item:deal_1"]')).toEqual(['item:burger_1', 'item:deal_1']);
    expect(parseFavoriteKeys('not json')).toEqual([]);
    expect(parseFavoriteKeys(null)).toEqual([]);

    let keys = toggleFavoriteKey([], 'item:drink_1');
    keys = toggleFavoriteKey(keys, 'group:VGRP_TIKKA');
    keys = toggleFavoriteKey(keys, 'item:deal_1');
    expect(keys).toEqual(['item:drink_1', 'group:VGRP_TIKKA', 'item:deal_1']);

    // Custom reordering up/down with bounds checks
    keys = moveFavoriteKey(keys, 'item:deal_1', 'up');
    expect(keys).toEqual(['item:drink_1', 'item:deal_1', 'group:VGRP_TIKKA']);
    expect(moveFavoriteKey(keys, 'item:drink_1', 'up')).toEqual(keys);
    expect(moveFavoriteKey(keys, 'group:VGRP_TIKKA', 'down')).toEqual(keys);
    expect(moveFavoriteKey(keys, 'missing', 'up')).toEqual(keys);

    // Resolving against live menu cards preserves exact custom order and skips deleted items
    const cards = buildMenuCards(SAMPLE_MENU);
    const resolved = resolveFavoriteEntries(cards, ['item:deleted_99', ...keys]);
    expect(resolved.map(cardFavoriteKey)).toEqual(['item:drink_1', 'item:deal_1', 'group:VGRP_TIKKA']);

    // Toggle removes when already pinned
    expect(toggleFavoriteKey(keys, 'item:deal_1')).toEqual(['item:drink_1', 'group:VGRP_TIKKA']);

    // Prune drops stale/deleted keys
    expect(pruneFavoriteKeys(['item:deleted_99', ...keys, 'item:drink_1'], cards)).toEqual([
      'item:drink_1',
      'item:deal_1',
      'group:VGRP_TIKKA',
    ]);
  });

  it('saves POS favorites only to db.settings (synced via POS-only setting_posFavoriteCards, never public /categories or /menu)', async () => {
    expect(SYNCED_SETTING_KEYS.has(POS_FAVORITES_SETTING_KEY)).toBe(true);

    const storedSettings = new Map<string, unknown>();
    const catPutSpy = vi.spyOn(db.categories, 'put').mockImplementation(async () => '');
    const menuPutSpy = vi.spyOn(db.menu, 'put').mockImplementation(async () => '');
    const auditAddSpy = vi.spyOn(db.auditLogs, 'add').mockImplementation(async () => 1);
    const settingsPutSpy = vi.spyOn(db.settings, 'put').mockImplementation(async (entry) => {
      storedSettings.set(entry.key, entry.value);
      return entry.key;
    });
    vi.spyOn(db.settings, 'get').mockImplementation(async (key: string) =>
      storedSettings.has(key) ? { key, value: storedSettings.get(key) } : undefined,
    );

    const cards = buildMenuCards(SAMPLE_MENU);
    const saved = await saveFavoriteKeys(
      ['item:deleted_old', 'group:VGRP_TIKKA', 'item:burger_1'],
      'owner',
      cards,
    );

    expect(saved).toEqual(['group:VGRP_TIKKA', 'item:burger_1']);
    expect(settingsPutSpy).toHaveBeenCalledWith({
      key: POS_FAVORITES_SETTING_KEY,
      value: ['group:VGRP_TIKKA', 'item:burger_1'],
    });
    expect(await getFavoriteKeys()).toEqual(['group:VGRP_TIKKA', 'item:burger_1']);
    expect(catPutSpy).not.toHaveBeenCalled();
    expect(menuPutSpy).not.toHaveBeenCalled();
    expect(auditAddSpy).toHaveBeenCalledTimes(1);
    expect(auditAddSpy.mock.calls[0][0]).toMatchObject({
      action: 'FAVORITES_UPDATED',
      user: 'owner',
      details: '2 POS favorite items saved',
    });
  });
});
