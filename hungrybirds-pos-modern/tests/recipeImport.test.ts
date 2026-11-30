import { describe, expect, it } from 'vitest';
import {
  buildRecipeSourceOptions,
  mergeImportedRecipes,
  roundRecipeQty,
  scaleIngredientQty,
  stageDishIngredients,
} from '../src/lib/recipeImport';
import type { Category, MenuItem, Recipe } from '../src/lib/db/types';
import type { RecipeDraft } from '../src/lib/menu';

describe('multi-dish recipe ingredient import & merge', () => {
  it('accumulates selected ingredients from two dishes and resolves overlaps by sum, replace, or skip', () => {
    // Pick 2 ingredients from Dish 1 (leaving out sauce)
    const afterDish1 = stageDishIngredients(
      [],
      [
        { inventoryId: 'inv_dough', qtyRequired: 0.4 },
        { inventoryId: 'inv_cheese', qtyRequired: 0.1 },
      ],
      'Fajita Pizza - Large',
      1,
      'sum',
    );
    expect(afterDish1).toEqual([
      { inventoryId: 'inv_dough', qty: 0.4, sources: ['Fajita Pizza - Large'] },
      { inventoryId: 'inv_cheese', qty: 0.1, sources: ['Fajita Pizza - Large'] },
    ]);

    // Pick 2 ingredients from Dish 2 (overlapping cheese + new tikka cubes) under 'sum'
    const summed = stageDishIngredients(
      afterDish1,
      [
        { inventoryId: 'inv_cheese', qtyRequired: 0.15 },
        { inventoryId: 'inv_tikka', qtyRequired: 0.25 },
      ],
      'Tikka Roll',
      1,
      'sum',
    );
    expect(summed).toEqual([
      { inventoryId: 'inv_dough', qty: 0.4, sources: ['Fajita Pizza - Large'] },
      { inventoryId: 'inv_cheese', qty: 0.25, sources: ['Fajita Pizza - Large', 'Tikka Roll'] },
      { inventoryId: 'inv_tikka', qty: 0.25, sources: ['Tikka Roll'] },
    ]);

    const replaced = stageDishIngredients(
      afterDish1,
      [{ inventoryId: 'inv_cheese', qtyRequired: 0.2 }],
      'Tikka Roll',
      1,
      'replace',
    );
    expect(replaced).toEqual([
      { inventoryId: 'inv_dough', qty: 0.4, sources: ['Fajita Pizza - Large'] },
      { inventoryId: 'inv_cheese', qty: 0.2, sources: ['Tikka Roll'] },
    ]);

    const skipped = stageDishIngredients(
      afterDish1,
      [
        { inventoryId: 'inv_cheese', qtyRequired: 0.2 },
        { inventoryId: 'inv_tikka', qtyRequired: 0.25 },
      ],
      'Tikka Roll',
      1,
      'skip',
    );
    expect(skipped).toEqual([
      { inventoryId: 'inv_dough', qty: 0.4, sources: ['Fajita Pizza - Large'] },
      { inventoryId: 'inv_cheese', qty: 0.1, sources: ['Fajita Pizza - Large'] },
      { inventoryId: 'inv_tikka', qty: 0.25, sources: ['Tikka Roll'] },
    ]);
  });

  it('scales quantities accurately across presets and rounds floating-point sums to 3 decimals', () => {
    expect(scaleIngredientQty(0.4, 0.5)).toBe(0.2);
    expect(scaleIngredientQty(0.4, 1.5)).toBe(0.6);
    expect(scaleIngredientQty(0.35, 2)).toBe(0.7);
    expect(roundRecipeQty(0.1 + 0.2)).toBe(0.3);

    const staged = stageDishIngredients(
      [],
      [{ inventoryId: 'inv_cheese', qtyRequired: 0.1 }],
      'Dish A',
      1,
      'sum',
    );
    const scaledAndSummed = stageDishIngredients(
      staged,
      [{ inventoryId: 'inv_cheese', qtyRequired: 0.1 }],
      'Dish B',
      2,
      'sum',
    );
    expect(scaledAndSummed[0].qty).toBe(0.3);
  });

  it('merges staged items into existing draft recipes cleanly without mutating inputs', () => {
    const existing: RecipeDraft[] = [
      { inventoryId: '', qtyRequired: '' },
      { inventoryId: 'inv_dough', qtyRequired: '0.2' },
    ];
    const staged = [
      { inventoryId: 'inv_dough', qty: 0.1, sources: ['Dish 1'] },
      { inventoryId: 'inv_cheese', qty: 0.25, sources: ['Dish 2'] },
    ];

    expect(mergeImportedRecipes(existing, staged, 'sum')).toEqual([
      { inventoryId: 'inv_dough', qtyRequired: '0.3' },
      { inventoryId: 'inv_cheese', qtyRequired: '0.25' },
    ]);
    expect(mergeImportedRecipes(existing, staged, 'replace')).toEqual([
      { inventoryId: 'inv_dough', qtyRequired: '0.1' },
      { inventoryId: 'inv_cheese', qtyRequired: '0.25' },
    ]);
    expect(mergeImportedRecipes(existing, staged, 'skip')).toEqual([
      { inventoryId: 'inv_dough', qtyRequired: '0.2' },
      { inventoryId: 'inv_cheese', qtyRequired: '0.25' },
    ]);
    // Originals remain untouched (independent snapshot copy)
    expect(existing).toHaveLength(2);
    expect(existing[1].qtyRequired).toBe('0.2');
  });

  it('builds source dish list excluding self & zero-recipe dishes, with unsaved siblings pinned first', () => {
    const categories: Category[] = [
      { id: 'c_pizza', name: 'Pizza' },
      { id: 'c_rolls', name: 'Rolls' },
    ];
    const menu: MenuItem[] = [
      { id: 'm_empty', categoryId: 'c_pizza', name: 'Water Bottle', price: 80 },
      { id: 'm_roll', categoryId: 'c_rolls', name: 'Tikka Roll', price: 450 },
      { id: 'm_fajita', categoryId: 'c_pizza', name: 'Fajita Pizza', price: 1200 },
      { id: 'm_sib_saved', categoryId: 'c_pizza', name: 'Saved Sibling Stale', price: 700 },
      { id: 'm_self', categoryId: 'c_pizza', name: 'Current Self Dish', price: 900 },
    ];
    const recipes: Recipe[] = [
      { id: 1, menuItemId: 'm_roll', inventoryId: 'inv_tikka', qtyRequired: 0.2 },
      { id: 2, menuItemId: 'm_fajita', inventoryId: 'inv_dough', qtyRequired: 0.35 },
      { id: 3, menuItemId: 'm_sib_saved', inventoryId: 'inv_dough', qtyRequired: 0.2 },
      { id: 4, menuItemId: 'm_self', inventoryId: 'inv_dough', qtyRequired: 0.3 },
    ];

    const sources = buildRecipeSourceOptions({
      menu,
      recipes,
      categories,
      excludeMenuId: 'm_self',
      siblingVariants: [
        {
          index: 0,
          id: 'm_sib_saved',
          label: 'Small',
          recipes: [{ inventoryId: 'inv_dough', qtyRequired: '0.22' }],
        },
        {
          index: 1,
          label: 'Large (self)',
          recipes: [{ inventoryId: 'inv_dough', qtyRequired: '0.5' }],
        },
      ],
      excludeSiblingIndex: 1,
    });

    expect(sources.map((s) => s.name)).toEqual([
      'This card: Small',
      'Fajita Pizza',
      'Tikka Roll',
    ]);
    expect(sources[0].isSiblingDraft).toBe(true);
    expect(sources[0].recipes).toEqual([{ inventoryId: 'inv_dough', qtyRequired: 0.22 }]);
    expect(sources[1].categoryName).toBe('Pizza');
    expect(sources[2].categoryName).toBe('Rolls');
  });
});
