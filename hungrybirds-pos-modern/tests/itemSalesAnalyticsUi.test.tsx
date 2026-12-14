import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CategoryItemSalesGroup } from '../src/lib/categoryAnalytics';

vi.mock('../src/lib/useLive', () => ({
  useLive: (querier: () => unknown) => {
    const src = querier.toString();
    if (src.includes('.categories')) return [{ id: 'cat_ff', name: 'Fast Food' }];
    if (src.includes('getClosedShiftReports')) return [];
    if (src.includes('getShiftStart')) return '2026-12-14T10:00:00.000Z';
    return [];
  },
}));

import { CategoryItemSalesSection } from '../src/components/CategoryItemSalesSection';
import { SalesAnalyticsModal } from '../src/components/SalesAnalyticsModal';

const NOOP = () => {};

const GROUPS: CategoryItemSalesGroup[] = [
  {
    categoryId: 'cat_ff',
    categoryName: 'Fast Food',
    dishCount: 4,
    soldDishCount: 3,
    missingRecipeCount: 1,
    unitsSold: 12,
    grossRevenue: 7000,
    netRevenue: 6800,
    totalCost: 2600,
    grossProfit: 4200,
    hasAnyRecipeCost: true,
    sharePercent: 60,
    items: [
      {
        key: 'id:m1',
        menuItemId: 'm1',
        name: 'Zinger Burger',
        categoryId: 'cat_ff',
        categoryName: 'Fast Food',
        unitsSold: 6,
        totalWeightKg: 0,
        isWeighted: false,
        orderCount: 4,
        grossRevenue: 3600,
        netRevenue: 3500,
        totalCost: 1200,
        unitCost: 200,
        grossProfit: 2300,
        hasRecipeCost: true,
        categorySharePercent: 51.5,
      },
      {
        key: 'id:m2',
        menuItemId: 'm2',
        name: 'Club Sandwich',
        categoryId: 'cat_ff',
        categoryName: 'Fast Food',
        unitsSold: 4,
        totalWeightKg: 0,
        isWeighted: false,
        orderCount: 3,
        grossRevenue: 2400,
        netRevenue: 2300,
        totalCost: 1400,
        unitCost: 350,
        grossProfit: 900,
        hasRecipeCost: true,
        categorySharePercent: 33.8,
      },
      {
        key: 'id:m3',
        menuItemId: 'm3',
        name: 'Loaded Fries',
        categoryId: 'cat_ff',
        categoryName: 'Fast Food',
        unitsSold: 2,
        totalWeightKg: 0,
        isWeighted: false,
        orderCount: 2,
        grossRevenue: 1000,
        netRevenue: 1000,
        totalCost: 0,
        unitCost: 0,
        grossProfit: 1000,
        hasRecipeCost: false,
        categorySharePercent: 14.7,
      },
      {
        key: 'id:m4',
        menuItemId: 'm4',
        name: 'Unsold Wrap',
        categoryId: 'cat_ff',
        categoryName: 'Fast Food',
        unitsSold: 0,
        totalWeightKg: 0,
        isWeighted: false,
        orderCount: 0,
        grossRevenue: 0,
        netRevenue: 0,
        totalCost: 0,
        unitCost: 180,
        grossProfit: 0,
        hasRecipeCost: true,
        categorySharePercent: 0,
      },
    ],
  },
  {
    categoryId: 'cat_fish',
    categoryName: 'Seafood',
    dishCount: 1,
    soldDishCount: 1,
    missingRecipeCount: 0,
    unitsSold: 2,
    grossRevenue: 4500,
    netRevenue: 4500,
    totalCost: 2400,
    grossProfit: 2100,
    hasAnyRecipeCost: true,
    sharePercent: 40,
    items: [
      {
        key: 'id:m5',
        menuItemId: 'm5',
        name: 'Grilled Fish',
        categoryId: 'cat_fish',
        categoryName: 'Seafood',
        unitsSold: 2,
        totalWeightKg: 2.5,
        isWeighted: true,
        orderCount: 2,
        grossRevenue: 4500,
        netRevenue: 4500,
        totalCost: 2400,
        unitCost: 960,
        grossProfit: 2100,
        hasRecipeCost: true,
        categorySharePercent: 100,
      },
    ],
  },
  {
    categoryId: 'cat_drinks',
    categoryName: 'Cold Drinks',
    dishCount: 2,
    soldDishCount: 2,
    missingRecipeCount: 0,
    unitsSold: 7,
    grossRevenue: 1000,
    netRevenue: 1000,
    totalCost: 650,
    grossProfit: 350,
    hasAnyRecipeCost: true,
    sharePercent: 10,
    items: [
      {
        key: 'id:m6',
        menuItemId: 'm6',
        name: 'Pepsi 345ml',
        categoryId: 'cat_drinks',
        categoryName: 'Cold Drinks',
        unitsSold: 4,
        totalWeightKg: 0,
        isWeighted: false,
        orderCount: 4,
        grossRevenue: 400,
        netRevenue: 400,
        totalCost: 260,
        unitCost: 65,
        grossProfit: 140,
        hasRecipeCost: true,
        categorySharePercent: 40,
      },
      {
        key: 'id:m7',
        menuItemId: 'm7',
        name: 'Pepsi 1.5L',
        categoryId: 'cat_drinks',
        categoryName: 'Cold Drinks',
        unitsSold: 3,
        totalWeightKg: 0,
        isWeighted: false,
        orderCount: 3,
        grossRevenue: 600,
        netRevenue: 600,
        totalCost: 390,
        unitCost: 130,
        grossProfit: 210,
        hasRecipeCost: true,
        categorySharePercent: 60,
      },
    ],
  },
];

describe('Category-Wise Dish Sales & Cost UI (Slice 59)', () => {
  it('renders all 6 sold dishes across all categories with recipe cost, profit, weighted kg, and exports without a Top-5 cap', () => {
    const html = renderToStaticMarkup(
      <CategoryItemSalesSection groups={GROUPS} windowLabel="Current Active Shift" notify={NOOP} />,
    ).replaceAll('\u00a0', ' ');

    expect(html).toContain('All Dishes Sold by Category');
    expect(html).toContain('Fast Food');
    expect(html).toContain('Seafood');
    expect(html).toContain('Cold Drinks');
    expect(html).toContain('Zinger Burger');
    expect(html).toContain('Club Sandwich');
    expect(html).toContain('Loaded Fries');
    expect(html).toContain('Grilled Fish');
    expect(html).toContain('Pepsi 345ml');
    expect(html).toContain('Pepsi 1.5L');

    expect(html).toContain('2.5 kg (2)');
    expect(html).toContain('Rs 960/kg');
    expect(html).toContain('Rs 200/unit');
    expect(html).toContain('No recipe');
    expect(html).toContain('Gross Profit');
    expect(html).toContain('All Items CSV');
    expect(html).toContain('Print Report');
    expect(html).toContain('Show 0-sale items');
    expect(html).not.toContain('Unsold Wrap');
  });

  it('reveals 0-sale menu items and their live unit recipe costs when Show 0-sale items is enabled', () => {
    const html = renderToStaticMarkup(
      <CategoryItemSalesSection
        groups={GROUPS}
        windowLabel="Current Active Shift"
        defaultShowZeroSale
        notify={NOOP}
      />,
    ).replaceAll('\u00a0', ' ');

    expect(html).toContain('Unsold Wrap');
    expect(html).toContain('0 sold');
    expect(html).toContain('Rs 180/unit');
  });

  it('renders the full-width category item breakdown inside SalesAnalyticsModal instead of Top items', () => {
    const html = renderToStaticMarkup(<SalesAnalyticsModal onClose={NOOP} notify={NOOP} />);
    expect(html).toContain('All Dishes Sold by Category');
    expect(html).toContain('Top customers');
    expect(html).not.toContain('Top items');
  });
});
