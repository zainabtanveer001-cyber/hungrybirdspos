import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Category, MenuItem } from '../src/lib/db/types';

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

import { MenuGrid } from '../src/components/MenuGrid';

const NOOP = () => {};

describe('MenuGrid Separated Category Cards, Centered Headings & Break Lines (Slice 60)', () => {
  beforeEach(() => {
    fixtures.categories = [
      { id: 'cat_drinks', name: 'Cold Drinks' },
      { id: 'cat_bbq', name: 'BBQ' },
    ];
    fixtures.menu = [
      { id: 'm_pepsi', categoryId: 'cat_drinks', name: 'Pepsi 345ml', price: 100 },
      { id: 'm_tikka', categoryId: 'cat_bbq', name: 'Chicken Tikka', price: 500 },
      { id: 'm_malai', categoryId: 'cat_bbq', name: 'Malai Boti', price: 750 },
    ];
    fixtures.favoriteSetting = undefined;
  });

  it('renders each food category as a separate elevated card with centered heading pill and side break lines', () => {
    const html = renderToStaticMarkup(<MenuGrid onPick={NOOP} />);

    expect(html).toContain('aria-label="Cold Drinks"');
    expect(html).toContain('aria-label="BBQ"');
    expect(html).toContain('rounded-2xl border border-[#d6e4ff] shadow-sm');

    const dividerMatches = html.match(/data-testid="category-section-divider"/g) ?? [];
    expect(dividerMatches).toHaveLength(2);

    const leftLineMatches = html.match(/bg-gradient-to-r from-transparent/g) ?? [];
    const rightLineMatches = html.match(/bg-gradient-to-l from-transparent/g) ?? [];
    expect(leftLineMatches).toHaveLength(2);
    expect(rightLineMatches).toHaveLength(2);

    expect(html).toContain('bg-[#2941e0] px-2 py-0.5 rounded-full');
    expect(html).toContain('Cold Drinks');
    expect(html).toContain('BBQ');
  });

  it('applies the same centered heading and break-line card style to ★ Favorites when populated', () => {
    fixtures.favoriteSetting = {
      key: 'posFavoriteCards',
      value: ['item:m_tikka', 'item:m_pepsi'],
    };

    const html = renderToStaticMarkup(<MenuGrid onPick={NOOP} />);

    expect(html).toContain('aria-label="★ Favorites"');
    expect(html).toContain('data-testid="category-section-divider"');
    expect(html).toContain('Chicken Tikka');
    expect(html).toContain('Pepsi 345ml');
  });
});
