import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InventoryItem } from '../src/lib/db/types';
import type { ShiftReport } from '../src/lib/shift';

const fixtures = vi.hoisted(() => ({
  inventory: [] as InventoryItem[],
  shiftReport: null as ShiftReport | null,
}));

vi.mock('../src/lib/useLive', () => ({
  useLive: (querier: () => unknown) => {
    const src = querier.toString();
    if (src.includes('.inventory')) return fixtures.inventory;
    if (src.includes('getLowStockThreshold')) return 5;
    if (src.includes('buildShiftReport')) return fixtures.shiftReport;
    if (src.includes('getClosedShiftReports')) return [];
    return undefined;
  },
}));

import { InventoryModal } from '../src/components/InventoryModal';
import { ShiftSummaryModal } from '../src/components/ShiftSummaryModal';

const NOOP = () => {};

describe('Recipe-only shift consumption UI (ShiftSummaryModal & InventoryModal)', () => {
  beforeEach(() => {
    fixtures.inventory = [
      { id: 'inv_gas', name: 'Gas cylinder', stock: 5.8, unit: 'kg', cost: 440 },
    ];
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
      priceOverrides: { profit: 0, loss: 0, net: 0, adjustedLineCount: 0, adjustedOrderCount: 0 },
      ingredients: [
        {
          inventoryId: 'inv_gas',
          name: 'Gas cylinder',
          unit: 'kg',
          recipeQty: 0.04,
          manualQty: 0,
          qtyConsumed: 0.04,
          costPerUnit: 440,
          costConsumed: 17.6,
        },
      ],
      consumedCost: 17.6,
      grossProfit: 482.4,
      shiftExpenses: 0,
      netProfit: 482.4,
    };
  });

  it('shows only actual recipe consumption on ShiftSummaryModal with no manual noise or reset buttons', () => {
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
    expect(html).toContain('0.04 kg · Rs 440/unit');
    expect(html).toContain('Rs 17.60');
    expect(html).not.toContain('manual ');
    expect(html).not.toContain('Reset manual');
  });

  it('labels Stock on hand clearly in InventoryModal without manual wastage warnings or reset banners', () => {
    const html = renderToStaticMarkup(
      <InventoryModal onClose={NOOP} notify={NOOP} />,
    ).replace(/\u00a0/g, ' ');

    expect(html).toContain('Stock on hand');
    expect(html).toContain('Cost / unit');
    expect(html).not.toContain('Manual shift usage');
  });
});
