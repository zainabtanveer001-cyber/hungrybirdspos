import { useEffect, useRef } from 'react';
import { db } from '../lib/db';
import type { InventoryItem } from '../lib/db/types';
import {
  DEFAULT_LOW_STOCK_THRESHOLD,
  detectLowStockCrossings,
  formatLowStockToastMessage,
  getLowStockItems,
  getLowStockThreshold,
  roundStockQty,
} from '../lib/inventory';
import { useLive } from '../lib/useLive';

export interface LowStockAlertState {
  lowStockItems: InventoryItem[];
  outOfStockCount: number;
  threshold: number;
}

/**
 * Watches live raw inventory and notifies `notify` immediately whenever any ingredient
 * drops below `lowStockThreshold` (default 5) or reaches 0 stock.
 */
export function useLowStockAlert(
  enabled: boolean,
  notify: (message: string) => void,
): LowStockAlertState {
  const rawItems = useLive(() => db.inventory.toArray(), []);
  const threshold = useLive(() => getLowStockThreshold(), []) ?? DEFAULT_LOW_STOCK_THRESHOLD;
  const prevStocksRef = useRef<Map<string, number> | null>(null);

  useEffect(() => {
    if (!enabled) {
      prevStocksRef.current = null;
      return;
    }
    if (rawItems === undefined) return;

    const nextMap = new Map(rawItems.map((item) => [item.id, roundStockQty(Number(item.stock) || 0)]));
    if (prevStocksRef.current === null) {
      prevStocksRef.current = nextMap;
      return;
    }

    const crossed = detectLowStockCrossings(prevStocksRef.current, rawItems, threshold);
    prevStocksRef.current = nextMap;

    if (crossed.length > 0) {
      const msg = formatLowStockToastMessage(crossed, threshold);
      if (msg) notify(msg);
    }
  }, [enabled, rawItems, threshold, notify]);

  const items = rawItems ?? [];
  const lowStockItems = getLowStockItems(items, threshold);
  const outOfStockCount = lowStockItems.filter((i) => roundStockQty(Number(i.stock) || 0) <= 0).length;

  return {
    lowStockItems,
    outOfStockCount,
    threshold,
  };
}
