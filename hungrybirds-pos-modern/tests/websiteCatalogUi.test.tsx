import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Category, MenuItem } from '../src/lib/db/types';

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

import { AdminSettingsModal } from '../src/components/AdminSettingsModal';
import { DealMakerSection } from '../src/components/DealMakerSection';
import { MenuGrid } from '../src/components/MenuGrid';

const NOOP = () => {};

describe('Website Visibility & Channel UI Controls (Slice 43)', () => {
  beforeEach(() => {
    fixtures.categories = [
      { id: 'cat_burgers', name: 'Burgers' },
      { id: 'cat_staff', name: 'Counter Extras', channel: 'POS_ONLY' },
      { id: 'cat_web', name: 'Web Specials', channel: 'WEBSITE_ONLY' },
    ];
    fixtures.menu = [
      {
        id: 'm1',
        categoryId: 'cat_burgers',
        name: 'Zinger Burger',
        price: 650,
        showOnWebsite: true,
        websiteCategoryId: 'cat_web',
      },
      {
        id: 'm2',
        categoryId: 'cat_staff',
        name: 'Extra Foil Box',
        price: 50,
        showOnWebsite: false,
      },
      {
        id: 'm_deal',
        categoryId: 'cat_burgers',
        name: 'Online Combo',
        price: 999,
        isDeal: true,
        showOnWebsite: true,
        websiteCategoryId: 'cat_web',
        dealItems: [{ menuItemId: 'm1', name: 'Zinger Burger', qty: 1 }],
      },
    ];
  });

  it('hides WEBSITE_ONLY category tabs on POS MenuGrid while keeping POS_ONLY and BOTH categories', () => {
    const html = renderToStaticMarkup(<MenuGrid onPick={NOOP} />);

    expect(html).toContain('Burgers');
    expect(html).toContain('Counter Extras');
    expect(html).not.toContain('Web Specials');
  });

  it('renders category channel pickers, Website Category override dropdown, visibility badges, and 1-click toggles in AdminSettingsModal', () => {
    const html = renderToStaticMarkup(
      <AdminSettingsModal username="owner" notify={NOOP} onClose={NOOP} />,
    );

    expect(html).toContain('aria-label="New category channel"');
    expect(html).toContain('aria-label="Channel for Web Specials"');
    expect(html).toContain('aria-label="Show dish on website"');
    expect(html).toContain('aria-label="Website category"');
    expect(html).toContain('Web Cat: Web Specials');
    expect(html).toContain('POS Only');
    expect(html).toContain('aria-label="Hide Zinger Burger on website"');
    expect(html).toContain('aria-label="Show Extra Foil Box on website"');
  });

  it('renders Show Deal on Website and Deal website category selector in DealMakerSection', () => {
    const deal = fixtures.menu.find((m) => m.id === 'm_deal')!;
    const html = renderToStaticMarkup(
      <DealMakerSection
        menu={fixtures.menu}
        categories={fixtures.categories}
        recipes={[]}
        inventory={[]}
        username="owner"
        notify={NOOP}
        initialDeal={deal}
        onDeleteDeal={NOOP}
      />,
    );

    expect(html).toContain('Show Deal on Website');
    expect(html).toContain('aria-label="Deal website category"');
    expect(html).toContain('Web Specials (Website Only)');
    expect(html).toContain('Web Cat: Web Specials');
  });
});
