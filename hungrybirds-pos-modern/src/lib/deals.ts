import type {
  CartItem,
  DealComponent,
  DealFallbackRecipe,
  InventoryItem,
  MenuItem,
  Recipe,
} from './db/types';

export const DEFAULT_TARGET_MARGIN_PERCENT = 25;

export interface DealMetrics {
  regularTotal: number;
  ingredientCost: number;
  missingRecipeNames: string[];
  totalItemCount: number;
  maxBreakEvenDiscountRs: number;
  maxBreakEvenDiscountPercent: number;
  targetMarginPercent: number;
  targetMinPrice: number;
  maxTargetDiscountRs: number;
  maxTargetDiscountPercent: number;
  savingsRs: number;
  savingsPercent: number;
  netProfit: number;
  marginPercent: number;
  status: 'empty' | 'loss' | 'low_margin' | 'healthy';
}

function roundTwo(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100) / 100;
}

function roundOne(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 10) / 10;
}

/** True when a cart or historical sale line represents a pre-configured Deal / Combo. */
export function isDealLine(line: Pick<CartItem, 'isDeal' | 'dealItems'>): boolean {
  return Boolean(line.isDeal || (line.dealItems && line.dealItems.length > 0));
}

/** Multiplier applied to a single component inside one unit of a deal (`qty * weightKg` for weighted dishes). */
export function componentMultiplier(comp: Pick<DealComponent, 'qty' | 'weightKg'>): number {
  const qty = Math.max(0, Number(comp.qty) || 0);
  if (qty <= 0) return 0;
  const weight = Number(comp.weightKg);
  return Number.isFinite(weight) && weight > 0 ? qty * weight : qty;
}

/** Formats one deal component label, optionally scaled by the number of deals ordered (used on KOT & KDS). */
export function formatDealComponentLabel(
  comp: Pick<DealComponent, 'name' | 'qty' | 'weightKg'>,
  dealQty = 1,
): string {
  const scale = Math.max(1, Number(dealQty) || 1);
  const qty = Math.max(0, Number(comp.qty) || 0) * scale;
  const weight = Number(comp.weightKg);
  if (Number.isFinite(weight) && weight > 0) {
    const totalKg = Math.round(qty * weight * 1000) / 1000;
    return `${Number(totalKg.toFixed(3))}kg ${comp.name}`;
  }
  const cleanQty = Math.round(qty * 1000) / 1000;
  return `${cleanQty}x ${comp.name}`;
}

/** Concise comma-separated summary of a deal's included items (for menu previews & descriptions). */
export function formatDealSummary(dealItems: readonly DealComponent[] | undefined): string {
  if (!dealItems || dealItems.length === 0) return '';
  return dealItems.map((comp) => formatDealComponentLabel(comp, 1)).join(', ');
}

function buildRecipesByMenuId(recipes: readonly Recipe[]): Map<string, Recipe[]> {
  const map = new Map<string, Recipe[]>();
  for (const recipe of recipes) {
    if (!recipe.menuItemId) continue;
    const list = map.get(recipe.menuItemId);
    if (list) list.push(recipe);
    else map.set(recipe.menuItemId, [recipe]);
  }
  return map;
}

function resolveComponentRecipes(
  comp: DealComponent,
  recipesByMenuId: Map<string, Recipe[]>,
  menuById?: Map<string, MenuItem>,
): { recipes: DealFallbackRecipe[]; missingRecipe: boolean } {
  const live = recipesByMenuId.get(comp.menuItemId) ?? [];
  // Prefer live recipes whenever the dish still exists in menu (or live recipe rows were provided),
  // falling back to the saved snapshot only when that component dish has been deleted.
  const useLive = live.length > 0 || Boolean(menuById?.has(comp.menuItemId));
  const chosen: ReadonlyArray<{ inventoryId: string; qtyRequired: number }> = useLive
    ? live
    : (comp.fallbackRecipes ?? []);
  const positive = chosen
    .map((r) => ({ inventoryId: r.inventoryId, qtyRequired: Number(r.qtyRequired) || 0 }))
    .filter((r) => r.inventoryId && r.qtyRequired > 0);
  return { recipes: positive, missingRecipe: positive.length === 0 };
}

/**
 * Resolves base recipe ingredient requirements for an array of cart or sale lines.
 * Expands deal lines into their component dishes' live recipes (with deleted-dish fallback).
 * Modifier extras are handled separately by `collectModifierIngredientUsage`.
 */
export function collectLineIngredientRequirements(
  items: readonly CartItem[],
  recipes: readonly Recipe[],
  menuById?: Map<string, MenuItem>,
  excludeRefunded = false,
): Map<string, number> {
  const required = new Map<string, number>();
  const recipesByMenuId = buildRecipesByMenuId(recipes);

  for (const line of items || []) {
    const effQty = excludeRefunded
      ? Math.max(0, (Number(line.qty) || 0) - (Number(line.refundedQty) || 0))
      : Math.max(0, Number(line.qty) || 0);
    if (effQty <= 0) continue;

    const menuId = line.menuItemId || line.id;
    const liveMenu = menuById?.get(menuId);
    const dealComponents = line.dealItems?.length ? line.dealItems : liveMenu?.dealItems;

    if (dealComponents && dealComponents.length > 0) {
      for (const comp of dealComponents) {
        const compMult = componentMultiplier(comp) * effQty;
        if (compMult <= 0) continue;
        const { recipes: compRecipes } = resolveComponentRecipes(comp, recipesByMenuId, menuById);
        for (const r of compRecipes) {
          required.set(r.inventoryId, (required.get(r.inventoryId) || 0) + r.qtyRequired * compMult);
        }
      }
      continue;
    }

    const weight = Number(line.weightKg);
    const lineMult = Number.isFinite(weight) && weight > 0 ? effQty * weight : effQty;
    for (const r of recipesByMenuId.get(menuId) ?? []) {
      const qty = (Number(r.qtyRequired) || 0) * lineMult;
      if (qty > 0) {
        required.set(r.inventoryId, (required.get(r.inventoryId) || 0) + qty);
      }
    }
  }

  return required;
}

/**
 * Computes live cost, normal menu value, break-even max discount, target-margin max discount,
 * savings, and net profit health for a Deal Maker configuration.
 */
export function computeDealMetrics(
  dealItems: readonly DealComponent[],
  menuById: Map<string, MenuItem>,
  recipes: readonly Recipe[],
  inventoryById: Map<string, InventoryItem>,
  dealPrice: number,
  targetMarginPercent = DEFAULT_TARGET_MARGIN_PERCENT,
): DealMetrics {
  const recipesByMenuId = buildRecipesByMenuId(recipes);
  const missingSet = new Set<string>();
  const missingRecipeNames: string[] = [];

  let rawRegularTotal = 0;
  let rawIngredientCost = 0;
  let totalItemCount = 0;

  for (const comp of dealItems) {
    const qty = Math.max(0, Number(comp.qty) || 0);
    const mult = componentMultiplier(comp);
    if (mult <= 0) continue;
    totalItemCount += qty;

    const menuDish = menuById.get(comp.menuItemId);
    const displayName = menuDish?.name || comp.name;
    const unitPrice = Number(menuDish?.price) || 0;
    rawRegularTotal += unitPrice * mult;

    const { recipes: compRecipes, missingRecipe } = resolveComponentRecipes(comp, recipesByMenuId, menuById);
    if (missingRecipe) {
      if (!missingSet.has(displayName)) {
        missingSet.add(displayName);
        missingRecipeNames.push(displayName);
      }
      continue;
    }

    for (const r of compRecipes) {
      const unitCost = Number(inventoryById.get(r.inventoryId)?.cost) || 0;
      rawIngredientCost += r.qtyRequired * mult * unitCost;
    }
  }

  const regularTotal = roundTwo(rawRegularTotal);
  const ingredientCost = roundTwo(rawIngredientCost);
  const maxBreakEvenDiscountRs = Math.max(0, roundTwo(regularTotal - ingredientCost));
  const maxBreakEvenDiscountPercent =
    regularTotal > 0 ? roundOne((maxBreakEvenDiscountRs / regularTotal) * 100) : 0;

  const rawTarget = Number(targetMarginPercent);
  const clampedTarget = Math.min(95, Math.max(0, Number.isFinite(rawTarget) ? rawTarget : DEFAULT_TARGET_MARGIN_PERCENT));
  const targetMinPrice =
    ingredientCost <= 0 ? 0 : roundTwo(ingredientCost / (1 - clampedTarget / 100));
  const maxTargetDiscountRs = Math.max(0, roundTwo(regularTotal - targetMinPrice));
  const maxTargetDiscountPercent =
    regularTotal > 0 ? roundOne((maxTargetDiscountRs / regularTotal) * 100) : 0;

  const parsedPrice = Number(dealPrice);
  const cleanDealPrice = Math.max(0, Number.isFinite(parsedPrice) ? parsedPrice : 0);
  const savingsRs = Math.max(0, roundTwo(regularTotal - cleanDealPrice));
  const savingsPercent = regularTotal > 0 ? roundOne((savingsRs / regularTotal) * 100) : 0;
  const netProfit = roundTwo(cleanDealPrice - ingredientCost);
  const marginPercent = cleanDealPrice > 0 ? roundOne((netProfit / cleanDealPrice) * 100) : 0;

  let status: DealMetrics['status'] = 'healthy';
  if (dealItems.length === 0 || cleanDealPrice <= 0) {
    status = 'empty';
  } else if (ingredientCost > 0 && cleanDealPrice <= ingredientCost) {
    status = 'loss';
  } else if (ingredientCost > 0 && marginPercent < clampedTarget) {
    status = 'low_margin';
  }

  return {
    regularTotal,
    ingredientCost,
    missingRecipeNames,
    totalItemCount: roundTwo(totalItemCount),
    maxBreakEvenDiscountRs,
    maxBreakEvenDiscountPercent,
    targetMarginPercent: clampedTarget,
    targetMinPrice,
    maxTargetDiscountRs,
    maxTargetDiscountPercent,
    savingsRs,
    savingsPercent,
    netProfit,
    marginPercent,
    status,
  };
}

/** Calculates deal selling price from normal menu total minus a rupee discount amount. */
export function dealPriceFromDiscountRs(regularTotal: number, discountRs: number): number {
  const reg = Math.max(0, Number(regularTotal) || 0);
  const disc = Math.max(0, Number(discountRs) || 0);
  return Math.max(0, roundTwo(reg - disc));
}

/** Calculates deal selling price from normal menu total minus a percentage discount. */
export function dealPriceFromDiscountPercent(regularTotal: number, discountPercent: number): number {
  const reg = Math.max(0, Number(regularTotal) || 0);
  const pct = Math.min(100, Math.max(0, Number(discountPercent) || 0));
  return Math.max(0, roundTwo(reg * (1 - pct / 100)));
}

/**
 * Loads recipe rows once per unique menu item or deal component item using the caller's
 * indexed recipe query, supporting both Dexie IndexedDB and unit-test table mocks.
 */
export async function fetchRecipesForLines(
  items: readonly CartItem[],
  menuById: Map<string, MenuItem>,
  loadByMenuId: (menuItemId: string) => Promise<Recipe[]>,
): Promise<Recipe[]> {
  const ids = new Set<string>();
  for (const line of items || []) {
    const id = line.menuItemId || line.id;
    if (id) ids.add(id);
    const dealComponents = line.dealItems?.length ? line.dealItems : menuById.get(id)?.dealItems;
    if (dealComponents?.length) {
      for (const comp of dealComponents) {
        if (comp.menuItemId) ids.add(comp.menuItemId);
      }
    }
  }
  const batches = await Promise.all([...ids].map((id) => loadByMenuId(id)));
  return batches.flat();
}
