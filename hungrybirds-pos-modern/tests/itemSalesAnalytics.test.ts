import { describe, expect, it } from 'vitest';
import {
  computeCategoryItemBreakdown,
  filterAndSortCategoryItems,
  formatItemSoldMetric,
} from '../src/lib/categoryAnalytics';
import { buildItemSalesCsvRows, buildItemSalesPrintHtml } from '../src/lib/itemSalesReport';
import type { Category, InventoryItem, MenuItem, Recipe, Sale } from '../src/lib/db/types';

const categories: Category[] = [
  { id: 'cat_ff', name: 'Fast Food', channel: 'BOTH' },
  { id: 'cat_drinks', name: 'Cold Drinks', channel: 'BOTH' },
  { id: 'cat_fish', name: 'Seafood', channel: 'BOTH' },
  { id: 'cat_deals', name: 'Deals', channel: 'BOTH' },
  { id: 'cat_web', name: 'Web Exclusive', channel: 'WEBSITE_ONLY' },
];

const menu: MenuItem[] = [
  { id: 'm_zinger', categoryId: 'cat_ff', name: 'Zinger Burger', price: 600 },
  { id: 'm_fries', categoryId: 'cat_ff', name: 'Loaded Fries', price: 450 },
  { id: 'm_wings', categoryId: 'cat_ff', name: 'Hot Wings', price: 500 },
  { id: 'm_pepsi_sm', categoryId: 'cat_drinks', name: 'Pepsi 345ml', price: 100, variantGroupId: 'grp_pepsi' },
  { id: 'm_pepsi_lg', categoryId: 'cat_drinks', name: 'Pepsi 1.5L', price: 230, variantGroupId: 'grp_pepsi' },
  { id: 'm_fish', categoryId: 'cat_fish', name: 'Grilled Fish', price: 1800, soldByWeight: true },
  {
    id: 'm_deal1',
    categoryId: 'cat_deals',
    name: 'Combo Deal 1',
    price: 700,
    isDeal: true,
    dealItems: [
      { menuItemId: 'm_zinger', name: 'Zinger Burger', qty: 1 },
      { menuItemId: 'm_pepsi_sm', name: 'Pepsi 345ml', qty: 1 },
    ],
  },
  { id: 'm_web_only', categoryId: 'cat_web', name: 'Web Box', price: 900 },
];

const inventory: InventoryItem[] = [
  { id: 'inv_patty', name: 'Zinger Fillet', stock: 50, unit: 'pcs', cost: 200 },
  { id: 'inv_cheese', name: 'Cheese Slice', stock: 50, unit: 'pcs', cost: 40 },
  { id: 'inv_pepsi_sm', name: 'Pepsi Can', stock: 50, unit: 'pcs', cost: 70 },
  { id: 'inv_pepsi_lg', name: 'Pepsi 1.5L Bottle', stock: 20, unit: 'pcs', cost: 160 },
  { id: 'inv_fish', name: 'Raw Fish', stock: 20, unit: 'kg', cost: 950 },
];

const recipes: Recipe[] = [
  { id: 1, menuItemId: 'm_zinger', inventoryId: 'inv_patty', qtyRequired: 1 },
  { id: 2, menuItemId: 'm_wings', inventoryId: 'inv_patty', qtyRequired: 2 },
  { id: 3, menuItemId: 'm_pepsi_sm', inventoryId: 'inv_pepsi_sm', qtyRequired: 1 },
  { id: 4, menuItemId: 'm_pepsi_lg', inventoryId: 'inv_pepsi_lg', qtyRequired: 1 },
  { id: 5, menuItemId: 'm_fish', inventoryId: 'inv_fish', qtyRequired: 1 },
];

function makeSale(partial: Partial<Sale> & Pick<Sale, 'id' | 'items' | 'subtotal' | 'total'>): Sale {
  return {
    timestamp: '2026-12-14T18:00:00.000Z',
    orderType: 'DINE_IN',
    serverUser: 'owner',
    discountPercent: 0,
    discountAmount: 0,
    deliveryCharge: 0,
    packingCharge: 0,
    taxPercent: 0,
    taxAmount: 0,
    otherCharge: 0,
    payments: [{ method: 'Cash', amount: partial.total }],
    totalReceived: partial.total,
    totalChange: 0,
    ...partial,
  };
}

describe('Complete Category-Wise Dish Sales, Recipe Cost & Gross Profit Engine (Slice 59)', () => {
  it('combines modified items under the base dish while keeping sizes separate and calculating recipe cost & profit', () => {
    const sales: Sale[] = [
      makeSale({
        id: 1,
        items: [
          { id: 'm_zinger', menuItemId: 'm_zinger', name: 'Zinger Burger', price: 600, qty: 2 },
          { id: 'm_pepsi_sm', menuItemId: 'm_pepsi_sm', name: 'Pepsi 345ml', price: 100, qty: 1 },
          { id: 'm_pepsi_lg', menuItemId: 'm_pepsi_lg', name: 'Pepsi 1.5L', price: 230, qty: 1 },
        ],
        subtotal: 1530,
        total: 1530,
      }),
      makeSale({
        id: 2,
        items: [
          {
            id: 'm_zinger::Extra Cheese',
            menuItemId: 'm_zinger',
            name: 'Zinger Burger (Extra Cheese)',
            price: 680,
            qty: 2,
            refundedQty: 1, // 1 refunded -> 1 net
            modifiers: [
              { group: 'Extras', name: 'Extra Cheese', price: 80, inventoryId: 'inv_cheese', qtyRequired: 1 },
            ],
          },
          { id: 'm_fries', menuItemId: 'm_fries', name: 'Loaded Fries', price: 450, qty: 1 }, // no recipe
        ],
        subtotal: 1130,
        total: 1130,
      }),
      makeSale({
        id: 3,
        items: [
          { id: 'm_fish', menuItemId: 'm_fish', name: 'Grilled Fish', price: 4320, qty: 1, weightKg: 2.4, unitRate: 1800 },
          {
            id: 'm_deal1',
            menuItemId: 'm_deal1',
            name: 'Combo Deal 1',
            price: 700,
            qty: 2,
            isDeal: true,
            dealItems: menu.find((m) => m.id === 'm_deal1')!.dealItems,
          },
        ],
        subtotal: 5720,
        total: 5720,
      }),
    ];

    const allGroups = computeCategoryItemBreakdown({ sales, menu, categories, recipes, inventory });
    const soldOnly = filterAndSortCategoryItems(allGroups, { showZeroSale: false, sortBy: 'qty' });

    // Every sold dish appears cleanly under its category without Top-5 truncation
    const seafood = soldOnly.find((g) => g.categoryId === 'cat_fish')!;
    expect(seafood.items[0]).toMatchObject({
      name: 'Grilled Fish',
      unitsSold: 1,
      totalWeightKg: 2.4,
      isWeighted: true,
      netRevenue: 4320,
      totalCost: 2280, // 2.4 kg * 950
      unitCost: 950,
      grossProfit: 2040,
      hasRecipeCost: true,
    });
    expect(formatItemSoldMetric(seafood.items[0])).toBe('2.4 kg (1)');

    const fastFood = soldOnly.find((g) => g.categoryId === 'cat_ff')!;
    // Zinger Burger combines plain (qty 2 = Rs 1200) + Extra Cheese unrefunded (qty 1 = Rs 680) across 2 orders
    // Cost = (2 * 200) + (1 * (200 + 40)) = 640
    expect(fastFood.items[0]).toMatchObject({
      name: 'Zinger Burger',
      unitsSold: 3,
      orderCount: 2,
      netRevenue: 1880,
      totalCost: 640,
      grossProfit: 1240,
      hasRecipeCost: true,
    });
    expect(fastFood.items[1]).toMatchObject({
      name: 'Loaded Fries',
      unitsSold: 1,
      netRevenue: 450,
      totalCost: 0,
      hasRecipeCost: false,
    });
    expect(fastFood.missingRecipeCount).toBe(1);

    // Bound sizes stay separate under Cold Drinks
    const drinks = soldOnly.find((g) => g.categoryId === 'cat_drinks')!;
    expect(drinks.items.map((i) => i.name)).toEqual(['Pepsi 1.5L', 'Pepsi 345ml']);

    // Deal counts under Deals using component recipes (2 * (200 + 70) = 540), without inflating Zinger/Pepsi counts
    const deals = soldOnly.find((g) => g.categoryId === 'cat_deals')!;
    expect(deals.items[0]).toMatchObject({
      name: 'Combo Deal 1',
      unitsSold: 2,
      netRevenue: 1400,
      totalCost: 540,
      unitCost: 270,
      grossProfit: 860,
    });

    // Zero-sale toggle reveals unsold POS items (Hot Wings with live unit cost 400) while hiding WEBSITE_ONLY categories
    const withZero = filterAndSortCategoryItems(allGroups, { showZeroSale: true, sortBy: 'qty' });
    const ffWithZero = withZero.find((g) => g.categoryId === 'cat_ff')!;
    const wings = ffWithZero.items.find((i) => i.name === 'Hot Wings')!;
    expect(wings).toMatchObject({
      unitsSold: 0,
      netRevenue: 0,
      totalCost: 0,
      unitCost: 400, // 2 * 200 live recipe cost
      hasRecipeCost: true,
    });
    expect(withZero.some((g) => g.categoryId === 'cat_web')).toBe(false);
  });

  it('supports search, sorting by revenue/profit/name, CSV export, and XSS-safe print HTML', () => {
    const sales: Sale[] = [
      makeSale({
        id: 10,
        items: [
          { id: 'm_xss', menuItemId: 'm_xss', name: 'Burger <script>alert(1)</script>', price: 500, qty: 3, categoryId: 'cat_ff', categoryName: 'Fast Food' },
          { id: 'm_wings', menuItemId: 'm_wings', name: 'Hot Wings', price: 500, qty: 1 },
        ],
        // 10% discount across 2000 subtotal -> 1800 net
        subtotal: 2000,
        discountPercent: 10,
        discountAmount: 200,
        total: 1800,
      }),
    ];

    const groups = computeCategoryItemBreakdown({ sales, menu, categories, recipes, inventory });
    const byProfit = filterAndSortCategoryItems(groups, { sortBy: 'profit', showZeroSale: false });
    expect(byProfit[0].items.map((i) => i.name)).toEqual([
      'Burger <script>alert(1)</script>',
      'Hot Wings',
    ]);
    // Hot Wings: 1 * 500 * 0.9 = 450 net, recipe cost 400 -> profit 50
    expect(byProfit[0].items[1]).toMatchObject({ netRevenue: 450, totalCost: 400, grossProfit: 50 });

    const byName = filterAndSortCategoryItems(groups, { sortBy: 'name', query: 'wings' });
    expect(byName).toHaveLength(1);
    expect(byName[0].items.map((i) => i.name)).toEqual(['Hot Wings']);

    const csv = buildItemSalesCsvRows(byProfit, 'Current Active Shift');
    expect(csv.headers).toContain('Total Cost (Rs)');
    expect(csv.headers).toContain('Gross Profit (Rs)');
    expect(csv.rows).toHaveLength(2);
    expect(csv.rows[1][1]).toBe('Hot Wings');
    expect(csv.rows[1][8]).toBe('400.00');
    expect(csv.rows[1][9]).toBe('50.00');

    const html = buildItemSalesPrintHtml({
      windowLabel: 'Current Active Shift',
      groups: byProfit,
    });
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('Total Recipe Cost');
    expect(html).toContain('Gross Profit');
  });
});
