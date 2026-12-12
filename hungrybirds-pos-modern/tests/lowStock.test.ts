import { describe, expect, it } from 'vitest';
import type { InventoryItem } from '../src/lib/db/types';
import {
  DEFAULT_LOW_STOCK_THRESHOLD,
  detectLowStockCrossings,
  formatLowStockItemSummary,
  formatLowStockToastMessage,
  getLowStockItems,
  getStockAlertLevel,
  isLowStockItem,
  sortInventoryByUrgency,
} from '../src/lib/inventory';

const SAMPLE: InventoryItem[] = [
  { id: '1', name: 'Chicken Breast', stock: 4.5, unit: 'kg', cost: 650 },
  { id: '2', name: 'Pepsi 345ml', stock: 0, unit: 'pcs', cost: 80 },
  { id: '3', name: 'Cooking Oil', stock: 5, unit: 'L', cost: 520 },
  { id: '4', name: 'Bun', stock: 2, unit: 'pcs', cost: 35 },
  { id: '5', name: 'All-Purpose Flour', stock: 12, unit: 'kg', cost: 160 },
];

describe('inventory low-stock rules (Slice 53)', () => {
  it('treats stock strictly below threshold (default 5) as low and 5 as ok', () => {
    expect(DEFAULT_LOW_STOCK_THRESHOLD).toBe(5);
    expect(isLowStockItem({ stock: 5 })).toBe(false);
    expect(getStockAlertLevel({ stock: 5 })).toBe('ok');

    expect(isLowStockItem({ stock: 4.99 })).toBe(true);
    expect(getStockAlertLevel({ stock: 4.99 })).toBe('low');

    expect(isLowStockItem({ stock: 0 })).toBe(true);
    expect(getStockAlertLevel({ stock: 0 })).toBe('out');

    // Custom thresholds including 0
    expect(isLowStockItem({ stock: 8 }, 10)).toBe(true);
    expect(isLowStockItem({ stock: 10 }, 10)).toBe(false);
    expect(isLowStockItem({ stock: 1 }, 0)).toBe(false);
    expect(isLowStockItem({ stock: 0 }, 0)).toBe(true);
  });

  it('extracts low-stock items and sorts inventory by urgency (out -> low -> ok)', () => {
    const low = getLowStockItems(SAMPLE);
    expect(low.map((i) => i.name)).toEqual(['Pepsi 345ml', 'Bun', 'Chicken Breast']);

    const sorted = sortInventoryByUrgency(SAMPLE);
    expect(sorted.map((i) => i.name)).toEqual([
      'Pepsi 345ml',
      'Bun',
      'Chicken Breast',
      'All-Purpose Flour',
      'Cooking Oil',
    ]);
  });

  it('detects newly crossed items below threshold or down to zero without false positives', () => {
    const previous = new Map<string, number>([
      ['1', 5],      // was ok (5), now drops to 4.5 -> should trigger
      ['2', 2],      // was low (2), now drops to 0 -> should trigger out-of-stock alert
      ['3', 8],      // was 8, now 5 -> still >= 5, should NOT trigger
      ['4', 2],      // was 2, stayed 2 -> should NOT trigger again
      ['5', 1],      // was 1, increased to 4 -> should NOT trigger
    ]);

    const current: InventoryItem[] = [
      { id: '1', name: 'Chicken Breast', stock: 4.5, unit: 'kg', cost: 650 },
      { id: '2', name: 'Pepsi 345ml', stock: 0, unit: 'pcs', cost: 80 },
      { id: '3', name: 'Cooking Oil', stock: 5, unit: 'L', cost: 520 },
      { id: '4', name: 'Bun', stock: 2, unit: 'pcs', cost: 35 },
      { id: '5', name: 'All-Purpose Flour', stock: 4, unit: 'kg', cost: 160 },
      { id: 'new', name: 'Garlic', stock: 2, unit: 'kg', cost: 400 },
    ];

    const crossed = detectLowStockCrossings(previous, current);
    expect(crossed.map((i) => i.id)).toEqual(['2', '1']);
  });

  it('formats clear single, out-of-stock, and multi-item toast messages and summaries', () => {
    expect(formatLowStockItemSummary(SAMPLE[0])).toBe('Chicken Breast (4.5 kg)');
    expect(formatLowStockItemSummary(SAMPLE[1])).toBe('Pepsi 345ml (0 pcs — Out)');

    expect(formatLowStockToastMessage([SAMPLE[1]])).toBe(
      'OUT OF STOCK: "Pepsi 345ml" is now 0 pcs!',
    );
    expect(formatLowStockToastMessage([SAMPLE[0]])).toBe(
      'Low stock warning: "Chicken Breast" dropped to 4.5 kg (below 5).',
    );
    expect(formatLowStockToastMessage([SAMPLE[1], SAMPLE[0]])).toBe(
      'Low stock warning (2 items below 5): Pepsi 345ml (0 pcs — Out), Chicken Breast (4.5 kg)',
    );
    expect(formatLowStockToastMessage([])).toBe('');
  });
});
