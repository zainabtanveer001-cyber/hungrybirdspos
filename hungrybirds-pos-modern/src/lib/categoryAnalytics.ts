import { collectLineIngredientRequirements, isDealLine } from './deals';
import { collectModifierIngredientUsage } from './modifiers';
import { isPosCategory } from './websiteCatalog';
import type { CartItem, Category, InventoryItem, MenuItem, Recipe, Sale } from './db/types';

export const UNCATEGORIZED_ID = 'uncategorized';

export type ItemSalesSortMode = 'qty' | 'revenue' | 'profit' | 'name';

export interface ItemSalesRow {
  key: string;
  menuItemId: string;
  name: string;
  categoryId: string;
  categoryName: string;
  unitsSold: number;
  totalWeightKg: number;
  isWeighted: boolean;
  orderCount: number;
  grossRevenue: number;
  netRevenue: number;
  totalCost: number;
  unitCost: number;
  grossProfit: number;
  hasRecipeCost: boolean;
  categorySharePercent: number;
}

export interface CategoryItemSalesGroup {
  categoryId: string;
  categoryName: string;
  dishCount: number;
  soldDishCount: number;
  missingRecipeCount: number;
  unitsSold: number;
  grossRevenue: number;
  netRevenue: number;
  totalCost: number;
  grossProfit: number;
  hasAnyRecipeCost: boolean;
  sharePercent: number;
  items: ItemSalesRow[];
}

interface ItemAccumulator {
  key: string;
  menuItemId: string;
  name: string;
  categoryId: string;
  categoryName: string;
  unitsSold: number;
  totalWeightKg: number;
  isWeighted: boolean;
  saleIds: Set<string>;
  grossRevenue: number;
  netRevenue: number;
  totalCost: number;
  hasRecipeCost: boolean;
  catalogUnitCost: number;
}

function stripModifierSuffix(rawName: string): string {
  return rawName.replace(/\s*\([^)]*\)\s*$/, '').trim() || rawName;
}

function resolveSoldDishIdentity(
  line: CartItem,
  menuById: Map<string, MenuItem>,
): { key: string; menuItemId: string; name: string } {
  const rawMenuId = String(line.menuItemId || '').trim();
  const fallbackId = String(line.id || '').trim();
  const baseId = rawMenuId || (fallbackId.includes('::') ? fallbackId.split('::')[0] : fallbackId);
  const liveItem = baseId ? menuById.get(baseId) : undefined;
  const rawName = String(line.name || 'Unnamed item').trim() || 'Unnamed item';
  const cleanName = liveItem?.name?.trim() || (line.modifiers?.length ? stripModifierSuffix(rawName) : rawName);

  return {
    key: baseId ? `id:${baseId}` : `name:${cleanName.toLowerCase()}`,
    menuItemId: baseId,
    name: cleanName,
  };
}

function computeLineRecipeCost(
  line: CartItem,
  recipes: Recipe[],
  recipesByMenuId: Map<string, Recipe[]>,
  inventoryById: Map<string, InventoryItem>,
  menuById: Map<string, MenuItem>,
): { cost: number; hasRecipe: boolean } {
  const menuId = line.menuItemId || line.id;
  const isDeal = isDealLine(line) || Boolean(menuById.get(menuId)?.dealItems?.length);
  const scopedRecipes = isDeal ? recipes : (recipesByMenuId.get(menuId) ?? []);
  const required = collectLineIngredientRequirements([line], scopedRecipes, menuById, true);
  const modUsage = collectModifierIngredientUsage([line], true);

  let cost = 0;
  for (const [inventoryId, qty] of required) {
    const unitCost = Number(inventoryById.get(inventoryId)?.cost) || 0;
    cost += qty * unitCost;
  }
  for (const [inventoryId, modQty] of modUsage) {
    const unitCost = Number(inventoryId ? inventoryById.get(inventoryId)?.cost : 0) || 0;
    cost += modQty * unitCost;
  }

  return {
    cost: roundMoney(cost),
    hasRecipe: required.size > 0 || modUsage.size > 0,
  };
}

function computeCatalogItemUnitCost(
  item: MenuItem,
  recipes: Recipe[],
  recipesByMenuId: Map<string, Recipe[]>,
  inventoryById: Map<string, InventoryItem>,
  menuById: Map<string, MenuItem>,
): { unitCost: number; hasRecipe: boolean } {
  const syntheticLine: CartItem = {
    id: item.id,
    menuItemId: item.id,
    name: item.name,
    price: item.price,
    qty: 1,
    ...(item.soldByWeight ? { weightKg: 1, unitRate: item.price } : {}),
    ...(item.isDeal ? { isDeal: true } : {}),
    ...(item.dealItems?.length ? { dealItems: item.dealItems } : {}),
  };
  const res = computeLineRecipeCost(syntheticLine, recipes, recipesByMenuId, inventoryById, menuById);
  return { unitCost: res.cost, hasRecipe: res.hasRecipe };
}

/** Formats sold quantity cleanly, showing total kg and order count for weighted dishes. */
export function formatItemSoldMetric(
  row: Pick<ItemSalesRow, 'unitsSold' | 'totalWeightKg' | 'isWeighted'>,
): string {
  if (row.isWeighted && row.totalWeightKg > 0) {
    const cleanKg = Math.round(row.totalWeightKg * 1000) / 1000;
    return `${cleanKg} kg (${row.unitsSold})`;
  }
  return `${row.unitsSold} sold`;
}

/**
 * Aggregates EVERY dish sold grouped under its food category, including live recipe/modifier
 * cost, per-unit/kg cost, gross profit, and optional 0-sale active menu items.
 */
export function computeCategoryItemBreakdown({
  sales,
  menu,
  categories,
  recipes = [],
  inventory = [],
  categoryId,
}: {
  sales: Sale[];
  menu: MenuItem[];
  categories: Category[];
  recipes?: Recipe[];
  inventory?: InventoryItem[];
  categoryId?: string;
}): CategoryItemSalesGroup[] {
  const menuById = new Map(menu.map((m) => [m.id, m]));
  const categoryNameById = new Map(categories.map((c) => [c.id, c.name]));
  const categoryById = new Map(categories.map((c) => [c.id, c]));
  const inventoryById = new Map(inventory.map((i) => [i.id, i]));
  const recipesByMenuId = new Map<string, Recipe[]>();
  for (const r of recipes) {
    const list = recipesByMenuId.get(r.menuItemId);
    if (list) list.push(r);
    else recipesByMenuId.set(r.menuItemId, [r]);
  }

  const accByKey = new Map<string, ItemAccumulator>();

  for (let saleIndex = 0; saleIndex < sales.length; saleIndex++) {
    const sale = sales[saleIndex];
    const saleKey = String(sale.id ?? sale.cloudId ?? sale.timestamp ?? saleIndex);

    for (const line of sale.items || []) {
      const effectiveQty = Math.max(0, (Number(line.qty) || 0) - (Number(line.refundedQty) || 0));
      if (effectiveQty <= 0) continue;

      const resolvedCat = resolveLineCategory(line, menuById, categoryNameById);
      if (categoryId !== undefined && resolvedCat.categoryId !== categoryId) continue;

      const dish = resolveSoldDishIdentity(line, menuById);
      const gross = effectiveQty * (Number(line.price) || 0);
      const net = gross * computeSaleLineNetMultiplier(sale, line);
      const lineWeight = Number(line.weightKg);
      const isLineWeighted = Number.isFinite(lineWeight) && lineWeight > 0;
      const lineCost = computeLineRecipeCost(line, recipes, recipesByMenuId, inventoryById, menuById);

      const existing = accByKey.get(dish.key) ?? {
        key: dish.key,
        menuItemId: dish.menuItemId,
        name: dish.name,
        categoryId: resolvedCat.categoryId,
        categoryName: resolvedCat.categoryName,
        unitsSold: 0,
        totalWeightKg: 0,
        isWeighted: false,
        saleIds: new Set<string>(),
        grossRevenue: 0,
        netRevenue: 0,
        totalCost: 0,
        hasRecipeCost: false,
        catalogUnitCost: 0,
      };

      existing.unitsSold += effectiveQty;
      if (isLineWeighted) {
        existing.isWeighted = true;
        existing.totalWeightKg += effectiveQty * lineWeight;
      }
      existing.saleIds.add(saleKey);
      existing.grossRevenue += gross;
      existing.netRevenue += net;
      existing.totalCost += lineCost.cost;
      if (lineCost.hasRecipe) existing.hasRecipeCost = true;
      accByKey.set(dish.key, existing);
    }
  }

  // Merge active POS catalog items (so "Show 0-sale items" works immediately and empty categories appear if filtered)
  for (const item of menu) {
    const cat = categoryById.get(item.categoryId);
    if (cat && !isPosCategory(cat)) continue;
    const itemCatId = item.categoryId || UNCATEGORIZED_ID;
    if (categoryId !== undefined && itemCatId !== categoryId) continue;

    const key = `id:${item.id}`;
    const catalogCost = computeCatalogItemUnitCost(item, recipes, recipesByMenuId, inventoryById, menuById);
    const existing = accByKey.get(key);
    if (existing) {
      if (!existing.hasRecipeCost && catalogCost.hasRecipe) {
        existing.hasRecipeCost = true;
      }
      existing.catalogUnitCost = catalogCost.unitCost;
      continue;
    }

    accByKey.set(key, {
      key,
      menuItemId: item.id,
      name: item.name,
      categoryId: itemCatId,
      categoryName: categoryNameById.get(itemCatId) || (itemCatId === UNCATEGORIZED_ID ? 'Uncategorized' : itemCatId),
      unitsSold: 0,
      totalWeightKg: 0,
      isWeighted: Boolean(item.soldByWeight),
      saleIds: new Set<string>(),
      grossRevenue: 0,
      netRevenue: 0,
      totalCost: 0,
      hasRecipeCost: catalogCost.hasRecipe,
      catalogUnitCost: catalogCost.unitCost,
    });
  }

  const byCategory = new Map<string, { categoryId: string; categoryName: string; items: ItemAccumulator[] }>();
  for (const acc of accByKey.values()) {
    const bucket = byCategory.get(acc.categoryId) ?? {
      categoryId: acc.categoryId,
      categoryName: acc.categoryName,
      items: [],
    };
    bucket.items.push(acc);
    byCategory.set(acc.categoryId, bucket);
  }

  const rawGroups = [...byCategory.values()].map((bucket) => {
    const netRevenue = roundMoney(bucket.items.reduce((sum, item) => sum + item.netRevenue, 0));
    const grossRevenue = roundMoney(bucket.items.reduce((sum, item) => sum + item.grossRevenue, 0));
    const totalCost = roundMoney(bucket.items.reduce((sum, item) => sum + item.totalCost, 0));
    const unitsSold = bucket.items.reduce((sum, item) => sum + item.unitsSold, 0);
    const grossProfit = roundMoney(netRevenue - totalCost);

    const rows: ItemSalesRow[] = bucket.items
      .map((acc) => {
        const itemNet = roundMoney(acc.netRevenue);
        const itemGross = roundMoney(acc.grossRevenue);
        const itemCost = roundMoney(acc.totalCost);
        const weightRounded = Math.round(acc.totalWeightKg * 1000) / 1000;
        const unitCost =
          acc.unitsSold > 0
            ? acc.isWeighted && weightRounded > 0
              ? roundMoney(itemCost / weightRounded)
              : roundMoney(itemCost / acc.unitsSold)
            : acc.catalogUnitCost;
        const itemProfit = roundMoney(itemNet - itemCost);
        const categorySharePercent =
          netRevenue > 0 ? Math.round((itemNet / netRevenue) * 1000) / 10 : 0;

        return {
          key: acc.key,
          menuItemId: acc.menuItemId,
          name: acc.name,
          categoryId: acc.categoryId,
          categoryName: acc.categoryName,
          unitsSold: acc.unitsSold,
          totalWeightKg: weightRounded,
          isWeighted: acc.isWeighted,
          orderCount: acc.saleIds.size,
          grossRevenue: itemGross,
          netRevenue: itemNet,
          totalCost: itemCost,
          unitCost,
          grossProfit: itemProfit,
          hasRecipeCost: acc.hasRecipeCost,
          categorySharePercent,
        };
      })
      .sort((a, b) => {
        const aSold = a.unitsSold > 0 ? 1 : 0;
        const bSold = b.unitsSold > 0 ? 1 : 0;
        return (
          bSold - aSold ||
          b.unitsSold - a.unitsSold ||
          b.netRevenue - a.netRevenue ||
          a.name.localeCompare(b.name)
        );
      });

    const soldRows = rows.filter((r) => r.unitsSold > 0);
    return {
      categoryId: bucket.categoryId,
      categoryName: bucket.categoryName,
      dishCount: rows.length,
      soldDishCount: soldRows.length,
      missingRecipeCount: soldRows.filter((r) => !r.hasRecipeCost).length,
      unitsSold,
      grossRevenue,
      netRevenue,
      totalCost,
      grossProfit,
      hasAnyRecipeCost: soldRows.some((r) => r.hasRecipeCost) || rows.some((r) => r.hasRecipeCost),
      sharePercent: 0,
      items: rows,
    };
  });

  const grandNet = rawGroups.reduce((sum, g) => sum + g.netRevenue, 0);
  return rawGroups
    .map((group) => ({
      ...group,
      sharePercent: grandNet > 0 ? Math.round((group.netRevenue / grandNet) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.netRevenue - a.netRevenue || b.unitsSold - a.unitsSold || a.categoryName.localeCompare(b.categoryName));
}

function compareItemRows(a: ItemSalesRow, b: ItemSalesRow, sortBy: ItemSalesSortMode): number {
  const aSold = a.unitsSold > 0 ? 1 : 0;
  const bSold = b.unitsSold > 0 ? 1 : 0;
  if (aSold !== bSold && sortBy !== 'name') return bSold - aSold;

  if (sortBy === 'revenue') {
    return b.netRevenue - a.netRevenue || b.unitsSold - a.unitsSold || a.name.localeCompare(b.name);
  }
  if (sortBy === 'profit') {
    return b.grossProfit - a.grossProfit || b.netRevenue - a.netRevenue || a.name.localeCompare(b.name);
  }
  if (sortBy === 'name') {
    return a.name.localeCompare(b.name);
  }
  return (
    b.unitsSold - a.unitsSold ||
    b.totalWeightKg - a.totalWeightKg ||
    b.netRevenue - a.netRevenue ||
    a.name.localeCompare(b.name)
  );
}

/** Filters categories & dishes by search query and 0-sale toggle, sorting dishes within each category. */
export function filterAndSortCategoryItems(
  groups: readonly CategoryItemSalesGroup[],
  options: { query?: string; showZeroSale?: boolean; sortBy?: ItemSalesSortMode } = {},
): CategoryItemSalesGroup[] {
  const q = String(options.query || '').trim().toLowerCase();
  const showZeroSale = Boolean(options.showZeroSale);
  const sortBy: ItemSalesSortMode = options.sortBy ?? 'qty';

  const result: CategoryItemSalesGroup[] = [];
  for (const group of groups) {
    const categoryMatches = Boolean(q) && group.categoryName.toLowerCase().includes(q);
    const filteredItems = group.items
      .filter((item) => {
        if (!showZeroSale && item.unitsSold <= 0) return false;
        if (!q || categoryMatches) return true;
        return item.name.toLowerCase().includes(q);
      })
      .sort((a, b) => compareItemRows(a, b, sortBy));

    if (filteredItems.length === 0) continue;

    result.push({
      ...group,
      dishCount: filteredItems.length,
      soldDishCount: filteredItems.filter((i) => i.unitsSold > 0).length,
      missingRecipeCount: filteredItems.filter((i) => i.unitsSold > 0 && !i.hasRecipeCost).length,
      items: filteredItems,
    });
  }

  return result;
}


export interface SaleCategoryShare {
  categoryId: string;
  categoryName: string;
  unitsSold: number;
  grossRevenue: number;
  netRevenue: number;
}

export interface CategorySalesRow {
  categoryId: string;
  categoryName: string;
  unitsSold: number;
  orderCount: number;
  grossRevenue: number;
  netRevenue: number;
  sharePercent: number;
}

function roundMoney(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100) / 100;
}

/** Resolves an order line's category ID and display name using item snapshot first, then live menu/categories. */
export function resolveLineCategory(
  line: CartItem,
  menuById: Map<string, MenuItem>,
  categoryNameById: Map<string, string>,
): { categoryId: string; categoryName: string } {
  const menuCat = menuById.get(line.menuItemId || line.id)?.categoryId;
  const categoryId = line.categoryId || menuCat || UNCATEGORIZED_ID;
  const liveName = categoryNameById.get(categoryId);
  const categoryName =
    liveName ||
    line.categoryName ||
    (categoryId === UNCATEGORIZED_ID ? 'Uncategorized' : categoryId);
  return { categoryId, categoryName };
}

/**
 * Computes the proportional net-multiplier (`(originalGross - discounts) / originalGross`)
 * for a sale so order-level and loyalty discounts distribute evenly across mixed-category items.
 */
export function computeSaleNetMultiplier(sale: Sale): number {
  const originalGross = (sale.items || []).reduce(
    (sum, line) => sum + (Number(line.qty) || 0) * (Number(line.price) || 0),
    0,
  );
  if (originalGross <= 0) return 1;
  const subtotalBase = Number(sale.subtotal) || originalGross;
  const orderDiscount =
    Number(sale.discountAmount) ||
    (subtotalBase * (Number(sale.discountPercent) || 0)) / 100;
  const totalDiscounts = Math.max(0, orderDiscount + (Number(sale.loyaltyDiscount) || 0));
  return Math.max(0, (originalGross - totalDiscounts) / originalGross);
}

/**
 * Per-line net multiplier: when a sale mixes Deals and regular dishes, order-level % discounts
 * are allocated to non-deal items while loyalty discounts apportion across post-discount net.
 */
export function computeSaleLineNetMultiplier(sale: Sale, line: CartItem): number {
  const items = sale.items || [];
  const hasDeals = items.some((entry) => isDealLine(entry));
  if (!hasDeals) return computeSaleNetMultiplier(sale);

  const originalGross = items.reduce(
    (sum, entry) => sum + (Number(entry.qty) || 0) * (Number(entry.price) || 0),
    0,
  );
  if (originalGross <= 0) return 1;

  const grossRegular = items.reduce(
    (sum, entry) => (isDealLine(entry) ? sum : sum + (Number(entry.qty) || 0) * (Number(entry.price) || 0)),
    0,
  );
  const pctBase = grossRegular > 0 ? grossRegular : (Number(sale.subtotal) || originalGross);
  const orderDiscount = Math.max(
    0,
    Number(sale.discountAmount) || (pctBase * (Number(sale.discountPercent) || 0)) / 100,
  );
  const loyaltyDiscount = Math.max(0, Number(sale.loyaltyDiscount) || 0);

  if (orderDiscount > 0 && grossRegular > 0 && orderDiscount <= grossRegular) {
    const orderMult = isDealLine(line) ? 1 : Math.max(0, (grossRegular - orderDiscount) / grossRegular);
    const afterOrder = Math.max(0, originalGross - orderDiscount);
    const loyaltyMult =
      loyaltyDiscount > 0 && afterOrder > 0 ? Math.max(0, (afterOrder - loyaltyDiscount) / afterOrder) : 1;
    return orderMult * loyaltyMult;
  }

  return computeSaleNetMultiplier(sale);
}

/**
 * Breaks a single sale down into its constituent food categories using unrefunded quantities
 * and net item revenue after proportional order/loyalty discounts.
 */
export function computeSaleCategoryShares(
  sale: Sale,
  menuById: Map<string, MenuItem>,
  categoryNameById: Map<string, string>,
): SaleCategoryShare[] {
  const byCategory = new Map<string, SaleCategoryShare>();

  for (const line of sale.items || []) {
    const effectiveQty = Math.max(0, (Number(line.qty) || 0) - (Number(line.refundedQty) || 0));
    if (effectiveQty <= 0) continue;

    const { categoryId, categoryName } = resolveLineCategory(line, menuById, categoryNameById);
    const gross = effectiveQty * (Number(line.price) || 0);
    const net = gross * computeSaleLineNetMultiplier(sale, line);

    const existing = byCategory.get(categoryId) ?? {
      categoryId,
      categoryName,
      unitsSold: 0,
      grossRevenue: 0,
      netRevenue: 0,
    };
    existing.unitsSold += effectiveQty;
    existing.grossRevenue += gross;
    existing.netRevenue += net;
    byCategory.set(categoryId, existing);
  }

  return [...byCategory.values()]
    .map((row) => ({
      ...row,
      grossRevenue: roundMoney(row.grossRevenue),
      netRevenue: roundMoney(row.netRevenue),
    }))
    .sort((a, b) => b.netRevenue - a.netRevenue || b.unitsSold - a.unitsSold || a.categoryName.localeCompare(b.categoryName));
}

/**
 * Aggregates sales across every food category, including configured categories with zero sales,
 * computing net revenue, gross revenue, units sold, order counts, and `% share`.
 */
export function computeCategoryBreakdown(
  sales: Sale[],
  menu: MenuItem[],
  categories: Category[],
): CategorySalesRow[] {
  const menuById = new Map(menu.map((m) => [m.id, m]));
  const categoryNameById = new Map(categories.map((c) => [c.id, c.name]));
  const rows = new Map<string, CategorySalesRow>();

  for (const cat of categories) {
    rows.set(cat.id, {
      categoryId: cat.id,
      categoryName: cat.name,
      unitsSold: 0,
      orderCount: 0,
      grossRevenue: 0,
      netRevenue: 0,
      sharePercent: 0,
    });
  }

  for (const sale of sales) {
    const shares = computeSaleCategoryShares(sale, menuById, categoryNameById);
    for (const share of shares) {
      const target = rows.get(share.categoryId) ?? {
        categoryId: share.categoryId,
        categoryName: share.categoryName,
        unitsSold: 0,
        orderCount: 0,
        grossRevenue: 0,
        netRevenue: 0,
        sharePercent: 0,
      };
      target.unitsSold += share.unitsSold;
      target.orderCount += 1;
      target.grossRevenue += share.grossRevenue;
      target.netRevenue += share.netRevenue;
      rows.set(share.categoryId, target);
    }
  }

  const list = [...rows.values()].filter(
    (row) => row.categoryId !== UNCATEGORIZED_ID || row.unitsSold > 0 || row.orderCount > 0,
  );
  const totalNet = list.reduce((sum, row) => sum + row.netRevenue, 0);

  return list
    .map((row) => {
      const netRevenue = roundMoney(row.netRevenue);
      const grossRevenue = roundMoney(row.grossRevenue);
      const sharePercent = totalNet > 0 ? Math.round((netRevenue / totalNet) * 1000) / 10 : 0;
      return {
        ...row,
        grossRevenue,
        netRevenue,
        sharePercent,
      };
    })
    .sort((a, b) => b.netRevenue - a.netRevenue || b.unitsSold - a.unitsSold || a.categoryName.localeCompare(b.categoryName));
}
