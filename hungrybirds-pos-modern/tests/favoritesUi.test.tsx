import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Category, MenuItem } from '../src/lib/db/types';
import { buildMenuCards } from '../src/lib/variants';

const fixtures = vi.hoisted(() => ({
  categories: [] as Category[],
  menu: [] as MenuItem[],
  favoriteSetting: undefined as { key: string; value: unknown } | undefined,
}));

vi.mock('../src/lib/useLive', () => ({
  useLive: (querier: () => unknown) => {
    const src = querier.toString();
    if (src.includes('.categories')) return fixtures.categories;
    if (src.includes('.menu')) return fixtures.menu;
    if (src.includes('.settings')) return fixtures.favoriteSetting;
    return [];
  },
}));

import { FavoritesManagerModal } from '../src/components/FavoritesManagerModal';
import { MenuGrid } from '../src/components/MenuGrid';

const MENU: MenuItem[] = [
  { id: 'burger_1', categoryId: 'cat_burgers', name: 'Zinger Burger', price: 650 },
  { id: 'fries_1', categoryId: 'cat_sides', name: 'Loaded Fries', price: 450 },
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

const CATEGORIES: Category[] = [
  { id: 'cat_burgers', name: 'Burgers' },
  { id: 'cat_sides', name: 'Sides' },
  { id: 'cat_pizza', name: 'Pizza' },
];

describe('POS-only ★ Favorites UI & Role Access', () => {
  beforeEach(() => {
    fixtures.categories = [...CATEGORIES];
    fixtures.menu = [...MENU];
    fixtures.favoriteSetting = undefined;
  });

  it('defaults to the ★ Favorites tab when favorites exist and renders only pinned items in custom order', () => {
    fixtures.favoriteSetting = {
      key: 'posFavoriteCards',
      value: ['group:VGRP_TIKKA', 'item:burger_1'],
    };

    const html = renderToStaticMarkup(
      <MenuGrid
        role="OWNER"
        username="owner"
        onPick={() => {}}
        onPickGroup={() => {}}
        notify={() => {}}
      />,
    ).replace(/\u00a0/g, ' ');

    // ★ Favorites pill is active by default; All Items is inactive
    expect(html).toMatch(/aria-pressed="true"[^>]*>.*?Favorites.*?2</);
    expect(html).toMatch(/aria-pressed="false"[^>]*>.*?All Items.*?3</);
    // Edit Favorites + Manage & Reorder controls are shown to OWNER
    expect(html).toContain('Edit Favorites');
    expect(html).toContain('Manage &amp; Reorder');
    // Shows pinned Tikka Pizza variant group BEFORE Zinger Burger, and excludes unpinned Loaded Fries
    expect(html).toContain('Tikka Pizza');
    expect(html).toContain('Zinger Burger');
    expect(html.indexOf('Tikka Pizza')).toBeLessThan(html.indexOf('Zinger Burger'));
    expect(html).not.toContain('Loaded Fries');
  });

  it('falls back to All Items when Favorites is empty and hides management controls from Cashiers & Waiters', () => {
    const emptyOwnerHtml = renderToStaticMarkup(
      <MenuGrid
        role="MANAGER"
        username="mgr"
        onPick={() => {}}
        onPickGroup={() => {}}
        notify={() => {}}
      />,
    );
    expect(emptyOwnerHtml).toMatch(/aria-pressed="true"[^>]*>.*?All Items/);
    expect(emptyOwnerHtml).toContain('Edit Favorites');

    // Cashier with favorites sees ★ Favorites active, but NEVER sees Edit/Manage controls
    const cashierHtml = renderToStaticMarkup(
      <MenuGrid
        role="CASHIER"
        username="ali"
        initialFavorites={['item:fries_1']}
        onPick={() => {}}
        onPickGroup={() => {}}
        notify={() => {}}
      />,
    );
    expect(cashierHtml).toMatch(/aria-pressed="true"[^>]*>.*?Favorites/);
    expect(cashierHtml).toContain('Loaded Fries');
    expect(cashierHtml).not.toContain('Edit Favorites');
    expect(cashierHtml).not.toContain('Manage &amp; Reorder');

    // Waiter with no favorites doesn't see an empty ★ Favorites tab
    const waiterEmptyHtml = renderToStaticMarkup(
      <MenuGrid
        role="WAITER"
        username="w1"
        onPick={() => {}}
        onPickGroup={() => {}}
        notify={() => {}}
      />,
    );
    expect(waiterEmptyHtml).not.toContain('>Favorites<');
    expect(waiterEmptyHtml).not.toContain('Edit Favorites');
  });

  it('renders FavoritesManagerModal with custom reorder controls and POS-only isolation notice', () => {
    const html = renderToStaticMarkup(
      <FavoritesManagerModal
        allCards={buildMenuCards(MENU)}
        categories={CATEGORIES}
        favoriteKeys={['group:VGRP_TIKKA', 'item:burger_1']}
        username="owner"
        onClose={() => {}}
        notify={() => {}}
      />,
    ).replace(/\u00a0/g, ' ');

    expect(html).toContain('Manage POS Favorites');
    expect(html).toContain('POS-only — Favorites never appear on the customer website');
    expect(html).toContain('★ Favorites Order (2)');
    expect(html).toContain('Move Tikka Pizza up');
    expect(html).toContain('Move Tikka Pizza down');
    expect(html).toContain('Remove Zinger Burger from Favorites');
    expect(html).toContain('Save Favorites (2)');
  });
});
