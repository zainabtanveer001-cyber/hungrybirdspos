import { afterEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/lib/db';
import { calculateCartTotals, updateCartLineWeight } from '../src/lib/cart';
import { getPnl } from '../src/lib/analytics';
import { buildShiftReport } from '../src/lib/shift';
import {
  applyInstantPrices,
  applyLinePriceOverride,
  canInstantPrice,
  computeLinePriceVariance,
  hasPriceOverride,
  resetLinePrice,
  summarizeCartPriceVariance,
  summarizeSalesPriceOverrides,
} from '../src/lib/priceOverride';
import type { CartItem, Sale } from '../src/lib/db/types';

const TODAY_ISO = new Date().toISOString();

describe('Owner-only Instant Price override logic', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('restricts instant pricing strictly to OWNER role', () => {
    expect(canInstantPrice('OWNER')).toBe(true);
    expect(canInstantPrice('MANAGER')).toBe(false);
    expect(canInstantPrice('CASHIER')).toBe(false);
    expect(canInstantPrice('WAITER')).toBe(false);
    expect(canInstantPrice(undefined)).toBe(false);
  });

  it('records loss below original price, profit above original price, Rs 0 free comps, multi-qty scaling, and clean reset', () => {
    const burger: CartItem = { id: 'b1', menuItemId: 'b1', name: 'Zinger Burger', price: 650, qty: 2 };
    const drink: CartItem = { id: 'd1', menuItemId: 'd1', name: 'Pepsi 500ml', price: 130, qty: 1 };

    const updated = applyInstantPrices(
      [burger, drink],
      { b1: 550, d1: 200 },
      'owner',
      'VIP adjustment',
    );

    // Burger: (550 - 650) * 2 = -Rs 200 loss
    expect(hasPriceOverride(updated[0])).toBe(true);
    expect(updated[0]).toMatchObject({
      price: 550,
      originalPrice: 650,
      priceOverrideBy: 'owner',
      priceOverrideNote: 'VIP adjustment',
    });
    expect(computeLinePriceVariance(updated[0])).toMatchObject({
      originalUnit: 650,
      currentUnit: 550,
      unitDiff: -100,
      totalDiff: -200,
      profit: 0,
      loss: 200,
    });

    // Drink: (200 - 130) * 1 = +Rs 70 profit
    expect(computeLinePriceVariance(updated[1])).toMatchObject({
      originalUnit: 130,
      currentUnit: 200,
      unitDiff: 70,
      totalDiff: 70,
      profit: 70,
      loss: 0,
    });

    // Cart summary & totals
    expect(summarizeCartPriceVariance(updated)).toEqual({
      profit: 70,
      loss: 200,
      net: -130,
      adjustedLineCount: 2,
      adjustedOrderCount: 1,
    });
    expect(
      calculateCartTotals(updated, {
        orderType: 'DINE_IN',
        discountPercent: 0,
        deliveryCharge: 0,
        packingCharge: 0,
        taxPercent: 0,
        otherCharge: 0,
        loyaltyPoints: 0,
      }).grandTotal,
    ).toBe(550 * 2 + 200);

    // Setting price to Rs 0 is allowed as full loss; resetting or typing original clears metadata
    const freeBurger = applyLinePriceOverride(updated[0], 0, 'owner');
    expect(freeBurger.price).toBe(0);
    expect(freeBurger.originalPrice).toBe(650);
    expect(computeLinePriceVariance(freeBurger).loss).toBe(1300);

    const restoredViaApply = applyLinePriceOverride(freeBurger, 650, 'owner');
    expect(hasPriceOverride(restoredViaApply)).toBe(false);
    expect(restoredViaApply.originalPrice).toBeUndefined();
    expect(restoredViaApply.priceOverrideNote).toBeUndefined();

    const resetExplicit = resetLinePrice(updated[1]);
    expect(resetExplicit.price).toBe(130);
    expect(resetExplicit.originalPrice).toBeUndefined();
  });

  it('syncs weighted item unitRate proportionally, restores originalUnitRate on reset, and clears override when re-weighed', () => {
    const fish: CartItem = {
      id: 'fish::wt:2:1',
      menuItemId: 'fish',
      name: 'Grilled Fish',
      price: 3600,
      qty: 1,
      weightKg: 2,
      unitRate: 1800,
    };

    const discountedFish = applyLinePriceOverride(fish, 3000, 'owner');
    expect(discountedFish).toMatchObject({
      price: 3000,
      originalPrice: 3600,
      unitRate: 1500,
      originalUnitRate: 1800,
    });
    expect(computeLinePriceVariance(discountedFish).loss).toBe(600);

    const resetFish = resetLinePrice(discountedFish);
    expect(resetFish).toMatchObject({ price: 3600, unitRate: 1800 });
    expect(resetFish.originalUnitRate).toBeUndefined();

    // Changing weight later restores catalog rate and drops stale override fields
    const reweighed = updateCartLineWeight([discountedFish], fish.id, 3);
    expect(reweighed[0]).toMatchObject({ weightKg: 3, unitRate: 1800, price: 5400 });
    expect(reweighed[0].originalPrice).toBeUndefined();
    expect(reweighed[0].originalUnitRate).toBeUndefined();
  });

  it('excludes refunded quantities from Instant Price summary and keeps P&L + Shift Summary free of double-counting', async () => {
    const mockSales: Sale[] = [
      {
        id: 101,
        timestamp: TODAY_ISO,
        orderType: 'DINE_IN',
        serverUser: 'owner',
        items: [
          // Qty 2 sold: Rs 500 instead of Rs 650 (-300 loss), 1 refunded -> effective loss = Rs 150
          { id: 'b1', menuItemId: 'b1', name: 'Burger', price: 500, qty: 2, refundedQty: 1, originalPrice: 650, priceOverrideBy: 'owner' },
          // Qty 1 sold: Rs 250 instead of Rs 150 (+100 profit), none refunded
          { id: 'f1', menuItemId: 'f1', name: 'Fries', price: 250, qty: 1, originalPrice: 150, priceOverrideBy: 'owner' },
        ],
        subtotal: 1250,
        discountPercent: 0,
        discountAmount: 0,
        deliveryCharge: 0,
        packingCharge: 0,
        taxPercent: 0,
        taxAmount: 0,
        otherCharge: 0,
        total: 1250,
        refundedAmount: 500,
        refundStatus: 'PARTIAL',
        payments: [{ method: 'Cash', amount: 1250 }],
        totalReceived: 1250,
        totalChange: 0,
      },
    ];

    expect(summarizeSalesPriceOverrides(mockSales)).toEqual({
      profit: 100,
      loss: 150,
      net: -50,
      adjustedLineCount: 2,
      adjustedOrderCount: 1,
    });

    vi.spyOn(db.sales, 'toArray').mockResolvedValue(mockSales);
    vi.spyOn(db.expenses, 'toArray').mockResolvedValue([]);
    vi.spyOn(db.inventory, 'toArray').mockResolvedValue([]);
    vi.spyOn(db.recipes, 'toArray').mockResolvedValue([]);
    vi.spyOn(db.menu, 'toArray').mockResolvedValue([]);
    vi.spyOn(db.categories, 'toArray').mockResolvedValue([]);
    vi.spyOn(db.settings, 'get').mockImplementation(async (key: string) => {
      if (key === 'shiftStartTime') {
        const d = new Date();
        d.setHours(0, 0, 0, 0);
        return { key, value: d.toISOString() };
      }
      if (key === 'shiftOpeningCash') return { key, value: 0 };
      return undefined;
    });

    const todayStr = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-${String(new Date().getDate()).padStart(2, '0')}`;
    const pnl = await getPnl(todayStr, todayStr);
    // Real net revenue = 1250 - 500 refund = 750; COGS = 0; Net = 750 (NOT double-counted with -50).
    expect(pnl.sales).toBe(750);
    expect(pnl.net).toBe(750);
    expect(pnl.priceOverrides).toEqual({
      profit: 100,
      loss: 150,
      net: -50,
      adjustedLineCount: 2,
      adjustedOrderCount: 1,
    });

    const shift = await buildShiftReport();
    expect(shift.totalSales).toBe(750);
    expect(shift.netProfit).toBe(750);
    expect(shift.priceOverrides).toEqual({
      profit: 100,
      loss: 150,
      net: -50,
      adjustedLineCount: 2,
      adjustedOrderCount: 1,
    });
  });
});
