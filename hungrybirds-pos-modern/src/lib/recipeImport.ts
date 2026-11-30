import type { Category, MenuItem, Recipe } from './db/types';
import type { RecipeDraft } from './menu';

export type DuplicateMergeMode = 'sum' | 'replace' | 'skip';

export const IMPORT_MULTIPLIER_PRESETS = [0.5, 1, 1.5, 2] as const;

export interface RecipeSourceLine {
  inventoryId: string;
  qtyRequired: number;
}

export interface RecipeSourceDish {
  id: string;
  name: string;
  categoryName: string;
  isSiblingDraft?: boolean;
  recipes: RecipeSourceLine[];
}

export interface StagedIngredient {
  inventoryId: string;
  qty: number;
  sources: string[];
}

/** Rounds positive recipe quantities to 3 decimals cleanly, returning 0 for non-positive/NaN values. */
export function roundRecipeQty(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.round(num * 1000) / 1000;
}

/** Scales an ingredient quantity by `multiplier`, rounded to 3 decimal places. */
export function scaleIngredientQty(qty: number, multiplier: number): number {
  return roundRecipeQty((Number(qty) || 0) * (Number(multiplier) || 0));
}

/**
 * Collects source dishes that have at least one valid recipe line for the importer UI.
 * Unsaved sibling drafts in a multi-variant card appear first and suppress stale saved duplicates.
 */
export function buildRecipeSourceOptions(params: {
  menu: readonly MenuItem[];
  recipes: readonly Recipe[];
  categories: readonly Category[];
  excludeMenuId?: string | null;
  siblingVariants?: ReadonlyArray<{
    index: number;
    id?: string;
    label: string;
    recipes: readonly RecipeDraft[];
  }>;
  excludeSiblingIndex?: number | null;
}): RecipeSourceDish[] {
  const {
    menu,
    recipes,
    categories,
    excludeMenuId = null,
    siblingVariants = [],
    excludeSiblingIndex = null,
  } = params;

  const categoryNameById = new Map(categories.map((c) => [c.id, c.name]));
  const recipesByMenuId = new Map<string, RecipeSourceLine[]>();

  for (const r of recipes) {
    const qty = roundRecipeQty(r.qtyRequired);
    if (!r.menuItemId || !r.inventoryId || qty <= 0) continue;
    const list = recipesByMenuId.get(r.menuItemId) ?? [];
    list.push({ inventoryId: r.inventoryId, qtyRequired: qty });
    recipesByMenuId.set(r.menuItemId, list);
  }

  const siblingSavedIds = new Set<string>();
  const siblingSources: RecipeSourceDish[] = [];

  for (const variant of siblingVariants) {
    if (variant.id) siblingSavedIds.add(variant.id);
    if (excludeSiblingIndex !== null && variant.index === excludeSiblingIndex) continue;

    const cleanLines: RecipeSourceLine[] = [];
    for (const row of variant.recipes || []) {
      const qty = roundRecipeQty(parseFloat(String(row.qtyRequired)));
      if (!row.inventoryId || qty <= 0) continue;
      cleanLines.push({ inventoryId: row.inventoryId, qtyRequired: qty });
    }
    if (cleanLines.length === 0) continue;

    const label = variant.label.trim() || `Variant #${variant.index + 1}`;
    siblingSources.push({
      id: `__sibling_${variant.index}`,
      name: `This card: ${label}`,
      categoryName: 'Current card',
      isSiblingDraft: true,
      recipes: cleanLines,
    });
  }

  const savedSources: RecipeSourceDish[] = [];
  for (const item of menu) {
    if (!item.id) continue;
    if (excludeMenuId && item.id === excludeMenuId) continue;
    if (siblingSavedIds.has(item.id)) continue;

    const lines = recipesByMenuId.get(item.id);
    if (!lines || lines.length === 0) continue;

    savedSources.push({
      id: item.id,
      name: item.name,
      categoryName: categoryNameById.get(item.categoryId) || 'Uncategorized',
      recipes: lines,
    });
  }

  savedSources.sort((a, b) => a.name.localeCompare(b.name));
  return [...siblingSources, ...savedSources];
}

/**
 * Adds cherry-picked ingredients from one dish (scaled by `multiplier`) into the staged
 * multi-dish import tray, resolving overlapping inventory items according to `mode`.
 */
export function stageDishIngredients(
  staged: readonly StagedIngredient[],
  picks: readonly RecipeSourceLine[],
  sourceDishName: string,
  multiplier: number,
  mode: DuplicateMergeMode,
): StagedIngredient[] {
  const next: StagedIngredient[] = staged.map((entry) => ({
    inventoryId: entry.inventoryId,
    qty: roundRecipeQty(entry.qty),
    sources: [...entry.sources],
  }));
  const indexById = new Map<string, number>();
  next.forEach((entry, idx) => indexById.set(entry.inventoryId, idx));

  const dishLabel = sourceDishName.trim();

  for (const pick of picks) {
    const scaled = scaleIngredientQty(pick.qtyRequired, multiplier);
    if (!pick.inventoryId || scaled <= 0) continue;

    const existingIdx = indexById.get(pick.inventoryId);
    if (existingIdx === undefined) {
      indexById.set(pick.inventoryId, next.length);
      next.push({
        inventoryId: pick.inventoryId,
        qty: scaled,
        sources: dishLabel ? [dishLabel] : [],
      });
      continue;
    }

    if (mode === 'sum') {
      const current = next[existingIdx];
      current.qty = roundRecipeQty(current.qty + scaled);
      if (dishLabel && !current.sources.includes(dishLabel)) {
        current.sources.push(dishLabel);
      }
    } else if (mode === 'replace') {
      next[existingIdx] = {
        inventoryId: pick.inventoryId,
        qty: scaled,
        sources: dishLabel ? [dishLabel] : [],
      };
    }
    // mode === 'skip': keep already-staged item and quantity untouched
  }

  return next;
}

/**
 * Merges staged ingredients into a dish's editable recipe draft as an independent copy,
 * removing empty placeholder rows and handling duplicates via `sum`, `replace`, or `skip`.
 */
export function mergeImportedRecipes(
  existingRows: readonly RecipeDraft[],
  staged: readonly StagedIngredient[],
  mode: DuplicateMergeMode,
): RecipeDraft[] {
  const result: RecipeDraft[] = (existingRows || [])
    .filter((row) => String(row.inventoryId || '').trim().length > 0)
    .map((row) => ({
      inventoryId: row.inventoryId.trim(),
      qtyRequired: String(row.qtyRequired ?? ''),
    }));

  const indexById = new Map<string, number>();
  result.forEach((row, idx) => {
    if (!indexById.has(row.inventoryId)) indexById.set(row.inventoryId, idx);
  });

  for (const item of staged) {
    const qty = roundRecipeQty(item.qty);
    if (!item.inventoryId || qty <= 0) continue;

    const existingIdx = indexById.get(item.inventoryId);
    if (existingIdx === undefined) {
      indexById.set(item.inventoryId, result.length);
      result.push({
        inventoryId: item.inventoryId,
        qtyRequired: String(qty),
      });
      continue;
    }

    if (mode === 'sum') {
      const prev = Math.max(0, parseFloat(String(result[existingIdx].qtyRequired)) || 0);
      result[existingIdx] = {
        inventoryId: item.inventoryId,
        qtyRequired: String(roundRecipeQty(prev + qty)),
      };
    } else if (mode === 'replace') {
      result[existingIdx] = {
        inventoryId: item.inventoryId,
        qtyRequired: String(qty),
      };
    }
    // mode === 'skip': preserve existing draft row unchanged
  }

  return result;
}
