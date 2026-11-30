import { afterEach, describe, expect, it, vi } from 'vitest';
import { compressImageFile, scaleImageDimensions } from '../src/lib/menu';
import {
  adjustStock,
  applyStockDelta,
  clearIngredientShiftDelta,
  convertAdjustmentQty,
  formatStockQty,
  getSubUnitLabel,
  SHIFT_STOCK_DELTAS_KEY,
} from '../src/lib/inventory';
import { computeSaleLiveCost, computeShiftUsage, getShiftStart } from '../src/lib/shift';
import { getPnl } from '../src/lib/analytics';
import { db } from '../src/lib/db';
import type { InventoryItem, Recipe, Sale } from '../src/lib/db/types';

describe('menu image upload & compression helpers', () => {
  it('keeps dimensions unchanged when within maxDimension', () => {
    expect(scaleImageDimensions(640, 480, 800)).toEqual({ width: 640, height: 480 });
  });

  it('scales down oversized landscape and portrait images preserving aspect ratio', () => {
    expect(scaleImageDimensions(1600, 1200, 800)).toEqual({ width: 800, height: 600 });
    expect(scaleImageDimensions(1000, 2000, 800)).toEqual({ width: 400, height: 800 });
  });

  it('rejects non-image files before reading', async () => {
    const fakeFile = { name: 'notes.txt', type: 'text/plain' } as unknown as File;
    await expect(compressImageFile(fakeFile)).rejects.toThrow('Please choose a valid image file.');
  });
});

describe('live shift inventory costing & manual stock deltas', () => {
  it('tracks manual stock reductions and offsets them on manual restock without going negative', () => {
    let deltas: Record<string, number> = {};
    deltas = applyStockDelta(deltas, 'inv_patty', -3);
    expect(deltas.inv_patty).toBe(3);

    // Correcting a -1 tap with +1 reduces manual consumption from 3 to 2
    deltas = applyStockDelta(deltas, 'inv_patty', 1);
    expect(deltas.inv_patty).toBe(2);

    // Adding 10 new units onto the shelf clears manual consumption to 0 (never negative)
    deltas = applyStockDelta(deltas, 'inv_patty', 10);
    expect(deltas.inv_patty).toBeUndefined();
  });

  it('dynamically updates shift consumed cost and P&L as inventory unit cost or stock changes', () => {
    const recipes: Recipe[] = [
      { menuItemId: 'm_burger', inventoryId: 'inv_patty', qtyRequired: 1 },
      { menuItemId: 'm_burger', inventoryId: 'inv_bun', qtyRequired: 1 },
    ];
    const sale: Sale = {
      id: 1,
      timestamp: '2026-11-21T10:00:00.000Z',
      orderType: 'DINE_IN',
      serverUser: 'owner',
      items: [
        {
          id: 'm_burger::Add-ons:Cheese',
          menuItemId: 'm_burger',
          name: 'Burger (Cheese)',
          price: 650,
          qty: 2,
        },
      ],
      subtotal: 1300,
      discountPercent: 0,
      discountAmount: 0,
      deliveryCharge: 0,
      packingCharge: 0,
      taxPercent: 0,
      taxAmount: 0,
      otherCharge: 0,
      total: 1300,
      payments: [{ method: 'Cash', amount: 1300 }],
      totalReceived: 1300,
      totalChange: 0,
    };

    const initialInventory: InventoryItem[] = [
      { id: 'inv_patty', name: 'Chicken Patty', stock: 20, unit: 'pcs', cost: 150 },
      { id: 'inv_bun', name: 'Burger Bun', stock: 20, unit: 'pcs', cost: 30 },
    ];

    // 2 burgers = 2 patties (300) + 2 buns (60) = Rs 360
    const firstPass = computeShiftUsage([sale], recipes, initialInventory, {});
    expect(firstPass.consumedCost).toBe(360);

    // Mid-shift: owner updates patty cost from 150 -> 180 (and legacy manual deltas are ignored)
    const updatedInventory: InventoryItem[] = [
      { id: 'inv_patty', name: 'Chicken Patty', stock: 17, unit: 'pcs', cost: 180 },
      { id: 'inv_bun', name: 'Burger Bun', stock: 18, unit: 'pcs', cost: 30 },
    ];
    const deltas = applyStockDelta({}, 'inv_patty', -1);

    // Live recalculation counts strictly recipe usage from sold items: 2 * 180 + 2 * 30 = Rs 420
    const secondPass = computeShiftUsage([sale], recipes, updatedInventory, deltas);
    expect(secondPass.consumedCost).toBe(420);
    expect(secondPass.manualCost).toBe(0);
    const pattyRow = secondPass.ingredients.find((r) => r.name === 'Chicken Patty');
    expect(pattyRow?.recipeQty).toBe(2);
    expect(pattyRow?.manualQty).toBe(0);
    expect(pattyRow?.qtyConsumed).toBe(2);
  });

  it('excludes refunded item quantities from live sale cost', () => {
    const recipes: Recipe[] = [{ menuItemId: 'm_burger', inventoryId: 'inv_patty', qtyRequired: 1 }];
    const inventoryById = new Map<string, InventoryItem>([
      ['inv_patty', { id: 'inv_patty', name: 'Chicken Patty', stock: 10, unit: 'pcs', cost: 200 }],
    ]);
    const partiallyRefundedSale: Sale = {
      id: 2,
      timestamp: '2026-11-21T11:00:00.000Z',
      orderType: 'DINE_IN',
      serverUser: 'owner',
      items: [{ id: 'm_burger', menuItemId: 'm_burger', name: 'Burger', price: 650, qty: 3, refundedQty: 1 }],
      subtotal: 1950,
      discountPercent: 0,
      discountAmount: 0,
      deliveryCharge: 0,
      packingCharge: 0,
      taxPercent: 0,
      taxAmount: 0,
      otherCharge: 0,
      total: 1950,
      refundedAmount: 650,
      refundStatus: 'PARTIAL',
      payments: [{ method: 'Cash', amount: 1950 }],
      totalReceived: 1950,
      totalChange: 0,
    };

    expect(computeSaleLiveCost(partiallyRefundedSale, recipes, inventoryById)).toBe(400);
  });

  it('keeps getShiftStart strictly read-only so Dexie liveQuery never throws ReadOnlyError (BUG-010)', async () => {
    const getSpy = vi.spyOn(db.settings, 'get').mockResolvedValue(undefined);
    const putSpy = vi.spyOn(db.settings, 'put').mockImplementation(() => {
      throw new Error('ReadOnlyError: put must not be called inside liveQuery');
    });
    try {
      const iso = await getShiftStart();
      expect(Number.isNaN(Date.parse(iso))).toBe(false);
      expect(putSpy).not.toHaveBeenCalled();
    } finally {
      getSpy.mockRestore();
      putSpy.mockRestore();
    }
  });
});

describe('sub-unit g/ml conversion, rounding, and manual shift delta reset (BUG-022)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('converts g/ml sub-units cleanly and formats 2 vs 3 decimal precision', () => {
    expect(getSubUnitLabel('kg')).toBe('g');
    expect(getSubUnitLabel('L')).toBe('ml');
    expect(getSubUnitLabel('pcs')).toBeNull();

    expect(convertAdjustmentQty(40, 'sub')).toBe(0.04);
    expect(convertAdjustmentQty(0.04, 'base')).toBe(0.04);
    expect(convertAdjustmentQty(-5, 'sub')).toBe(0);

    expect(formatStockQty(0.04)).toBe('0.04');
    expect(formatStockQty(0.045)).toBe('0.045');
    expect(formatStockQty(5.8)).toBe('5.80');
  });

  it('deducts exact 40g (0.04 kg) via adjustStock without creating shift consumption and ignores stale manual costs in P&L', async () => {
    const settingsStore = new Map<string, string>();
    const invRow: InventoryItem = {
      id: 'inv_gas',
      name: 'Gas cylinder',
      stock: 5.84,
      unit: 'kg',
      cost: 440,
    };

    const setSpy = vi.spyOn(db.settings, 'put').mockImplementation(async (row: { key: string; value: string }) => {
      settingsStore.set(row.key, row.value);
      return row.key;
    });
    vi.spyOn(db.inventory, 'update').mockImplementation(async (_id: string, patch: Partial<InventoryItem>) => {
      Object.assign(invRow, patch);
      return 1;
    });
    vi.spyOn(db.auditLogs, 'add').mockResolvedValue(1);

    // Deduct 40g (-0.04 kg) from 5.84 kg -> shelf stock becomes exact 5.80 without polluting shiftStockDeltas
    const gasDelta = convertAdjustmentQty(40, 'sub');
    await adjustStock(invRow, -gasDelta, 'owner');
    expect(invRow.stock).toBe(5.8);
    expect(settingsStore.has(SHIFT_STOCK_DELTAS_KEY)).toBe(false);
    expect(setSpy).not.toHaveBeenCalled();

    // P&L COGS uses strictly sold recipe consumption (0.04 * 440 = 17.6), never manual deltas
    vi.spyOn(db.sales, 'toArray').mockResolvedValue([
      {
        id: 1,
        timestamp: '2026-12-01T10:00:00.000Z',
        orderType: 'DINE_IN',
        serverUser: 'owner',
        items: [{ id: 'm_dish', menuItemId: 'm_dish', name: 'Dish', price: 200, qty: 1 }],
        subtotal: 200,
        discountPercent: 0,
        discountAmount: 0,
        deliveryCharge: 0,
        packingCharge: 0,
        taxPercent: 0,
        taxAmount: 0,
        otherCharge: 0,
        total: 200,
        payments: [{ method: 'Cash', amount: 200 }],
        totalReceived: 200,
        totalChange: 0,
      },
    ]);
    vi.spyOn(db.expenses, 'toArray').mockResolvedValue([]);
    vi.spyOn(db.inventory, 'toArray').mockResolvedValue([invRow]);
    vi.spyOn(db.recipes, 'toArray').mockResolvedValue([
      { menuItemId: 'm_dish', inventoryId: 'inv_gas', qtyRequired: 0.04 },
    ]);
    vi.spyOn(db.menu, 'toArray').mockResolvedValue([]);

    const pnl = await getPnl('2026-12-01', '2026-12-01');
    expect(pnl.cogs).toBeCloseTo(17.6, 2);

    // clearIngredientShiftDelta remains clean for any standalone cleanup utility call
    settingsStore.set(SHIFT_STOCK_DELTAS_KEY, JSON.stringify({ inv_gas: 5.8 }));
    vi.spyOn(db.settings, 'get').mockImplementation(async (key: string) =>
      settingsStore.has(key) ? { key, value: settingsStore.get(key)! } : undefined,
    );
    vi.spyOn(db.settings, 'delete').mockImplementation(async (key: string) => {
      settingsStore.delete(key);
    });
    await clearIngredientShiftDelta('inv_gas');
    expect(settingsStore.has(SHIFT_STOCK_DELTAS_KEY)).toBe(false);
  });
});
