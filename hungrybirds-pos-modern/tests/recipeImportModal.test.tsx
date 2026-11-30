import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RecipeImportModal } from '../src/components/RecipeImportModal';
import type { InventoryItem } from '../src/lib/db/types';
import type { RecipeSourceDish } from '../src/lib/recipeImport';

const INVENTORY: InventoryItem[] = [
  { id: 'inv_dough', name: 'Pizza Dough', unit: 'kg', stock: 10, cost: 400 },
  { id: 'inv_cheese', name: 'Mozzarella Cheese', unit: 'kg', stock: 5, cost: 1600 },
  { id: 'inv_tikka', name: 'Tikka Chicken', unit: 'kg', stock: 8, cost: 950 },
];

const SOURCES: RecipeSourceDish[] = [
  {
    id: 'm_fajita',
    name: 'Fajita Pizza',
    categoryName: 'Pizza',
    recipes: [
      { inventoryId: 'inv_dough', qtyRequired: 0.4 },
      { inventoryId: 'inv_cheese', qtyRequired: 0.15 },
    ],
  },
  {
    id: 'm_roll',
    name: 'Tikka Roll',
    categoryName: 'Rolls',
    recipes: [{ inventoryId: 'inv_tikka', qtyRequired: 0.2 }],
  },
];

describe('RecipeImportModal UI', () => {
  it('renders merge modes, source dish list, scaling presets, in-recipe indicators, and staged tray', () => {
    const html = renderToStaticMarkup(
      <RecipeImportModal
        targetLabel="Tikka Pizza — Large"
        sources={SOURCES}
        inventory={INVENTORY}
        existingInventoryIds={['inv_dough']}
        onImport={() => {}}
        onCancel={() => {}}
      />,
    );

    expect(html).toContain('Import Ingredients — Tikka Pizza — Large');
    expect(html).toContain('Combine / Sum');
    expect(html).toContain('Replace existing');
    expect(html).toContain('Skip duplicates');
    expect(html).toContain('Search dishes with recipes...');
    expect(html).toContain('Fajita Pizza');
    expect(html).toContain('Tikka Roll');
    expect(html).toContain('×0.5');
    expect(html).toContain('×1');
    expect(html).toContain('×1.5');
    expect(html).toContain('×2');
    expect(html).toContain('Pizza Dough');
    expect(html).toContain('In recipe');
    expect(html).toContain('Mozzarella Cheese');
    expect(html).toContain('Add 2 selected to tray');
    expect(html).toContain('Ingredients to import (0)');
  });
});
