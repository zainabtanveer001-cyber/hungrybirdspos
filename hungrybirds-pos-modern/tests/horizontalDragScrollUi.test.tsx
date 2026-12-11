import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Category, MenuItem } from '../src/lib/db/types';
import { buildMenuCards } from '../src/lib/variants';

const fixtures = vi.hoisted(() => ({
  categories: [] as Category[],
  menu: [] as MenuItem[],
}));

vi.mock('../src/lib/useLive', () => ({
  useLive: (querier: () => unknown) => {
    const src = querier.toString();
    if (src.includes('.categories')) return fixtures.categories;
    if (src.includes('.menu')) return fixtures.menu;
    if (src.includes('.settings')) return undefined;
    return [];
  },
}));

import { FavoritesManagerModal } from '../src/components/FavoritesManagerModal';
import { HorizontalDragScroll } from '../src/components/HorizontalDragScroll';
import { MenuGrid } from '../src/components/MenuGrid';

const CATEGORIES: Category[] = [
  { id: 'cat_burgers', name: 'Burgers' },
  { id: 'cat_pizza', name: 'Pizza' },
  { id: 'cat_deals', name: 'Hot Deals' },
  { id: 'cat_bbq', name: 'BBQ Platter' },
  { id: 'cat_shakes', name: 'Shakes & Drinks' },
];

const MENU: MenuItem[] = [
  { id: 'item_1', categoryId: 'cat_burgers', name: 'Zinger Burger', price: 650 },
  { id: 'item_2', categoryId: 'cat_pizza', name: 'Crown Crust', price: 1400 },
  { id: 'item_3', categoryId: 'cat_bbq', name: 'Malai Boti', price: 950 },
];

describe('HorizontalDragScroll POS UI integration', () => {
  beforeEach(() => {
    fixtures.categories = [...CATEGORIES];
    fixtures.menu = [...MENU];
  });

  it('renders HorizontalDragScroll cleanly with left-click drag attributes and hidden overflow arrows initially', () => {
    const html = renderToStaticMarkup(
      <HorizontalDragScroll ariaLabel="Test categories">
        <button type="button">Burgers</button>
        <button type="button">Pizza</button>
      </HorizontalDragScroll>,
    );

    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="Test categories"');
    expect(html).toContain('data-drag-scroll="left-click"');
    expect(html).toContain('overflow-x-auto');
    expect(html).toContain('scrollbar-none');
    expect(html).toContain('select-none');
    expect(html).toContain('touch-pan-x');
    expect(html).not.toContain('Scroll categories left');
    expect(html).not.toContain('Scroll categories right');
  });

  it('wires drag-scroll into the main POS MenuGrid categories bar', () => {
    const html = renderToStaticMarkup(
      <MenuGrid
        role="CASHIER"
        username="cashier"
        onPick={() => {}}
        onPickGroup={() => {}}
        notify={() => {}}
      />,
    );

    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="Menu categories"');
    expect(html).toContain('data-drag-scroll="left-click"');
    expect(html).toContain('scrollbar-none');
    expect(html).toContain('select-none');
    expect(html).toContain('Burgers');
    expect(html).toContain('BBQ Platter');
  });

  it('wires drag-scroll into the FavoritesManagerModal category filter strip', () => {
    const allCards = buildMenuCards(MENU);
    const html = renderToStaticMarkup(
      <FavoritesManagerModal
        allCards={allCards}
        categories={CATEGORIES}
        favoriteKeys={[]}
        username="owner"
        onClose={() => {}}
        notify={() => {}}
      />,
    );

    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="Filter menu by category"');
    expect(html).toContain('data-drag-scroll="left-click"');
    expect(html).toContain('scrollbar-none');
    expect(html).toContain('select-none');
    expect(html).toContain('Shakes &amp; Drinks');
  });
});
