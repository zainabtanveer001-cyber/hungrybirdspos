import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Category, MenuItem } from '../src/lib/db/types';
import type { MenuVariantGroup } from '../src/lib/variants';

const fixtures = vi.hoisted(() => ({
  categories: [] as Category[],
  menu: [] as MenuItem[],
}));

vi.mock('../src/lib/useLive', () => ({
  useLive: (querier: () => unknown) => {
    const src = querier.toString();
    if (src.includes('.categories')) return fixtures.categories;
    if (src.includes('.menu')) return fixtures.menu;
    return [];
  },
}));

import { MenuGrid } from '../src/components/MenuGrid';
import { VariantPickerModal } from '../src/components/VariantPickerModal';

const PIZZA_VARIANTS: MenuItem[] = [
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
    id: 'pizza_m',
    categoryId: 'cat_pizza',
    name: 'Tikka Pizza - Medium',
    price: 1100,
    variantGroupId: 'VGRP_TIKKA',
    variantGroupName: 'Tikka Pizza',
    variantLabel: 'Medium',
    variantOrder: 1,
  },
  {
    id: 'pizza_l',
    categoryId: 'cat_pizza',
    name: 'Tikka Pizza - Large',
    price: 1500,
    variantGroupId: 'VGRP_TIKKA',
    variantGroupName: 'Tikka Pizza',
    variantLabel: 'Large',
    variantOrder: 2,
  },
  {
    id: 'pizza_xl',
    categoryId: 'cat_pizza',
    name: 'Tikka Pizza - XL',
    price: 1900,
    variantGroupId: 'VGRP_TIKKA',
    variantGroupName: 'Tikka Pizza',
    variantLabel: 'XL',
    variantOrder: 3,
  },
];

describe('Bound variant MenuGrid card & VariantPickerModal UI', () => {
  beforeEach(() => {
    fixtures.categories = [{ id: 'cat_pizza', name: 'Pizza' }];
    fixtures.menu = [...PIZZA_VARIANTS];
  });

  it('renders 4 bound variants as one MenuGrid card with option count, price range, and combined cart badge', () => {
    const html = renderToStaticMarkup(
      <MenuGrid
        onPick={() => {}}
        onPickGroup={() => {}}
        cartQtyByMenuId={{ pizza_s: 1, pizza_l: 2 }}
      />,
    ).replace(/\u00a0/g, ' ');

    expect(html).toContain('Tikka Pizza');
    expect(html).toContain('4 options');
    expect(html).toContain('Rs 700 – Rs 1,900');
    expect(html).toContain('×3 in cart');
    expect(html).not.toContain('Tikka Pizza - Large');
  });

  it('renders ordered variant buttons, prices, and live per-size steppers inside VariantPickerModal', () => {
    const group: MenuVariantGroup = {
      kind: 'group',
      groupId: 'VGRP_TIKKA',
      name: 'Tikka Pizza',
      categoryId: 'cat_pizza',
      imageUrl: '',
      variants: PIZZA_VARIANTS,
      minPrice: 700,
      maxPrice: 1900,
    };

    const html = renderToStaticMarkup(
      <VariantPickerModal
        group={group}
        cartQtyByMenuId={{ pizza_s: 1, pizza_l: 2 }}
        onSelect={() => {}}
        onIncrement={() => {}}
        onDecrement={() => {}}
        onCancel={() => {}}
      />,
    ).replace(/\u00a0/g, ' ');

    expect(html).toContain('Tikka Pizza');
    expect(html).toContain('4 options available');
    expect(html).toContain('Small');
    expect(html).toContain('Rs 700');
    expect(html).toContain('Medium');
    expect(html).toContain('Rs 1,100');
    expect(html).toContain('Large');
    expect(html).toContain('Rs 1,500');
    expect(html).toContain('XL');
    expect(html).toContain('Rs 1,900');
    expect(html).toContain('Quantity in cart for Small');
    expect(html).toContain('Quantity in cart for Large');
    expect(html).not.toContain('Quantity in cart for Medium');
  });
});
