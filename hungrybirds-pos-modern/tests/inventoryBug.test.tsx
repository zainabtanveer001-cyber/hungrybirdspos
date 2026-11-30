import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InventoryItem } from '../src/lib/db/types';
import type { ShiftReport } from '../src/lib/shift';

const fixtures = vi.hoisted(() => ({
  inventory: [] as InventoryItem[],
  shiftDeltas: {} as Record<string, number>,
  shiftReport: null as ShiftReport | null,
}));

vi.mock('../src/lib/useLive', () => ({
  useLive: (querier: () => unknown) => {
    const src = querier.toString();
    if (src.includes('.inventory')) return fixtures.inventory;
    if (src.includes('getShiftStockDeltas')) return fixtures.shiftDeltas;
    if (src.includes('getLowStockThreshold')) return 5;
    if (src.includes('buildShiftReport')) return fixtures.shiftReport;
    if (src.includes('getClosedShiftReports')) return [];
    return undefined;
  },
}));

import { InventoryModal } from '../src/components/InventoryModal';
import { ShiftSummaryModal } from '../src/components/ShiftSummaryModal';

const NOOP = () => {};

describe('BUG-022 UI: ShiftSummaryModal & InventoryModal manual stock clarity and reset actions', () => {
  beforeEach(() => {
    fixtures.inventory = [
      { id: 'inv_gas', name: 'Gas cylinder', stock: 5.8, unit: 'kg', cost: 440 },
    ];
    fixtures.shiftDeltas = { inv_gas: 5.8 };
    fixtures.shiftReport = {
      startedAt: '2026-12-01T00:00:00.000Z',
      openingCash: 1000,
      totalSales: 500,
      orderCount: 1,
      packingCharges: 0,
      tax: 0,
      otherCharges: 0,
      dineIn: 500,
      takeaway: 0,
      delivery: 0,
      categorySales: [],
      cashCollected: 500,
      changeGiven: 0,
      netCash: 500,
      cardCollected: 0,
      onlineCollected: 0,
      expectedDrawerCash: 1500,
      discountsByStaff: [],
      totalDiscounts: 0,
      discountedOrderCount: 0,
      ingredients: [
        {
          inventoryId: 'inv_gas',
          name: 'Gas cylinder',
          unit: 'kg',
          recipeQty: 0.04,
          manualQty: 5.8,
          qtyConsumed: 5.84,
          costPerUnit: 440,
          costConsumed: 2569.6,
        },
      ],
      consumedCost: 2569.6,
      grossProfit: -2069.6,
      shiftExpenses: 0,
      netProfit: -2069.6,
    };
  });

  it('shows Reset manual button on ShiftSummaryModal rows that have manual shift consumption', () => {
    const html = renderToStaticMarkup(
      <ShiftSummaryModal
        username="owner"
        role="OWNER"
        onClose={NOOP}
        notify={NOOP}
        onClosed={NOOP}
      />,
    ).replace(/\u00a0/g, ' ');

    expect(html).toContain('Gas cylinder');
    expect(html).toContain('5.84 kg (recipe 0.04, manual 5.80)');
    expect(html).toContain('Reset manual usage for Gas cylinder');
    expect(html).toContain('Reset manual');
  });

  it('labels Stock on hand clearly in InventoryModal and shows Reset pill for active manual shift usage', () => {
    const html = renderToStaticMarkup(
      <InventoryModal onClose={NOOP} notify={NOOP} />,
    ).replace(/\u00a0/g, ' ');

    expect(html).toContain('Stock on hand');
    expect(html).toContain('Cost / unit');
    expect(html).toContain('updates your shelf count without adding shift wastage');
    expect(html).toContain('Manual shift usage recorded:');
    expect(html).toContain('5.80 kg');
    expect(html).toContain('Reset manual shift usage for Gas cylinder');
  });
});
