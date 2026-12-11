import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Category, MenuItem } from '../src/lib/db/types';

const { store, pushCategorySpy, pushMenuSpy } = vi.hoisted(() => ({
  store: {
    categories: new Map<string, Category>(),
    menu: new Map<string, MenuItem>(),
    recipes: [] as Array<{ id?: number; menuItemId: string; inventoryId: string; qtyRequired: number }>,
    auditLogs: [] as Array<Record<string, unknown>>,
  },
  pushCategorySpy: vi.fn(),
  pushMenuSpy: vi.fn(),
}));

vi.mock('../src/lib/db', () => ({
  db: {
    categories: {
      get: async (id: string) => store.categories.get(id),
      put: async (row: Category) => {
        store.categories.set(row.id, { ...row });
        return row.id;
      },
      delete: async (id: string) => {
        store.categories.delete(id);
      },
      toArray: async () => [...store.categories.values()],
    },
    menu: {
      get: async (id: string) => store.menu.get(id),
      put: async (row: MenuItem) => {
        store.menu.set(row.id, { ...row });
        return row.id;
      },
      toArray: async () => [...store.menu.values()],
      where: (field: string) => ({
        equals: (value: string) => ({
          count: async () => [...store.menu.values()].filter((m: any) => m[field] === value).length,
        }),
      }),
    },
    recipes: {
      where: (field: string) => ({
        equals: (value: string) => ({
          toArray: async () => store.recipes.filter((r: any) => r[field] === value),
          delete: async () => {
            store.recipes = store.recipes.filter((r: any) => r[field] !== value);
          },
        }),
      }),
      bulkAdd: async (rows: any[]) => {
        for (const r of rows) store.recipes.push({ ...r, id: store.recipes.length + 1 });
      },
    },
    auditLogs: {
      add: async (row: Record<string, unknown>) => {
        store.auditLogs.push(row);
        return store.auditLogs.length;
      },
    },
    transaction: async (...args: unknown[]) => {
      const fn = args[args.length - 1] as () => Promise<unknown>;
      return fn();
    },
  },
}));

vi.mock('../src/lib/sync', () => ({
  pushCategory: pushCategorySpy,
  pushMenu: pushMenuSpy,
}));

import {
  deleteCategory,
  saveCategory,
  saveDealItem,
  saveMenuItem,
  saveVariantGroup,
  setMenuItemWebsiteVisibility,
  updateCategoryChannel,
} from '../src/lib/menu';
import {
  getCategoryChannel,
  isPosCategory,
  isWebsiteCategory,
  normalizeWebsiteCategoryOverride,
  resolveWebsiteVisibility,
} from '../src/lib/websiteCatalog';

describe('Website visibility & separate POS/Website category mapping (Slice 43)', () => {
  beforeEach(() => {
    store.categories.clear();
    store.menu.clear();
    store.recipes = [];
    store.auditLogs = [];
    pushCategorySpy.mockReset();
    pushMenuSpy.mockReset();
  });

  it('resolves category channels, website overrides, and visibility defaults cleanly', () => {
    const bothCat: Category = { id: 'cat_burgers', name: 'Burgers' };
    const posOnlyCat: Category = { id: 'cat_staff', name: 'Counter Extras', channel: 'POS_ONLY' };
    const webOnlyCat: Category = { id: 'cat_web', name: 'Online Specials', channel: 'WEBSITE_ONLY' };
    const catMap = new Map<string, Category>([
      [bothCat.id, bothCat],
      [posOnlyCat.id, posOnlyCat],
      [webOnlyCat.id, webOnlyCat],
    ]);

    expect(getCategoryChannel(bothCat)).toBe('BOTH');
    expect(isPosCategory(bothCat)).toBe(true);
    expect(isWebsiteCategory(bothCat)).toBe(true);

    expect(isPosCategory(posOnlyCat)).toBe(true);
    expect(isWebsiteCategory(posOnlyCat)).toBe(false);

    expect(isPosCategory(webOnlyCat)).toBe(false);
    expect(isWebsiteCategory(webOnlyCat)).toBe(true);

    // Same-as-POS override collapses to undefined
    expect(normalizeWebsiteCategoryOverride('cat_burgers', 'cat_burgers')).toBeUndefined();
    expect(normalizeWebsiteCategoryOverride(' cat_web ', 'cat_burgers')).toBe('cat_web');

    // Legacy / default dish is visible under its POS category
    const defaultVis = resolveWebsiteVisibility(
      { categoryId: 'cat_burgers', showOnWebsite: undefined, available: true },
      catMap,
    );
    expect(defaultVis).toEqual({
      visible: true,
      effectiveCategoryId: 'cat_burgers',
      effectiveCategoryName: 'Burgers',
      isOverridden: false,
    });

    // Item in POS_ONLY category without override is automatically hidden on website
    const posOnlyVis = resolveWebsiteVisibility(
      { categoryId: 'cat_staff', showOnWebsite: true },
      catMap,
    );
    expect(posOnlyVis.visible).toBe(false);
    expect(posOnlyVis.reason).toBe('pos_only_category');

    // Same POS_ONLY item WITH Website-Only override becomes visible under Online Specials
    const remappedVis = resolveWebsiteVisibility(
      { categoryId: 'cat_staff', websiteCategoryId: 'cat_web', showOnWebsite: true },
      catMap,
    );
    expect(remappedVis).toEqual({
      visible: true,
      effectiveCategoryId: 'cat_web',
      effectiveCategoryName: 'Online Specials',
      isOverridden: true,
    });

    // Explicit showOnWebsite: false stays hidden even with WEBSITE_ONLY category
    const hiddenVis = resolveWebsiteVisibility(
      { categoryId: 'cat_burgers', websiteCategoryId: 'cat_web', showOnWebsite: false },
      catMap,
    );
    expect(hiddenVis.visible).toBe(false);
    expect(hiddenVis.reason).toBe('item_hidden');
  });

  it('persists category channels, dish/variant/deal visibility & overrides, and cleans up deleted categories', async () => {
    const posCat = await saveCategory('Counter Meals', 'owner', 'POS_ONLY');
    const webCat = await saveCategory('Web Signatures', 'owner', 'WEBSITE_ONLY');
    const bothCat = await saveCategory('Fast Food', 'owner');

    expect(posCat.channel).toBe('POS_ONLY');
    expect(webCat.channel).toBe('WEBSITE_ONLY');
    expect(bothCat.channel).toBeUndefined();

    // Update channel & back to BOTH
    const toggled = await updateCategoryChannel(posCat.id, 'BOTH', 'owner');
    expect(toggled?.channel).toBeUndefined();
    await updateCategoryChannel(posCat.id, 'POS_ONLY', 'owner');

    // Save single item hidden from website + remapped to WEBSITE_ONLY
    const zingerId = await saveMenuItem(
      {
        name: 'Special Zinger',
        price: 690,
        categoryId: posCat.id,
        websiteCategoryId: webCat.id,
        showOnWebsite: true,
      },
      [],
      'owner',
    );
    expect(store.menu.get(zingerId)?.websiteCategoryId).toBe(webCat.id);
    expect(store.menu.get(zingerId)?.showOnWebsite).toBe(true);

    // Quick visibility toggle updates IndexedDB and pushes to cloud
    await setMenuItemWebsiteVisibility([zingerId], false, 'owner');
    expect(store.menu.get(zingerId)?.showOnWebsite).toBe(false);
    expect(pushMenuSpy).toHaveBeenCalledWith(zingerId);

    // Save variant group with group websiteCategoryId + Small hidden while Large visible
    const pizzaGroup = await saveVariantGroup(
      {
        groupName: 'Supreme Pizza',
        categoryId: bothCat.id,
        websiteCategoryId: webCat.id,
        showOnWebsite: true,
        variants: [
          { label: 'Small', price: 800, recipes: [], showOnWebsite: false },
          { label: 'Large', price: 1600, recipes: [], showOnWebsite: true },
        ],
      },
      'owner',
    );
    const small = store.menu.get(pizzaGroup.itemIds[0])!;
    const large = store.menu.get(pizzaGroup.itemIds[1])!;
    expect(small.showOnWebsite).toBe(false);
    expect(small.websiteCategoryId).toBe(webCat.id);
    expect(large.showOnWebsite).toBe(true);
    expect(large.websiteCategoryId).toBe(webCat.id);

    // Save Deal with custom website category and hidden flag
    const dealId = await saveDealItem(
      {
        name: 'POS Dine-In Deal',
        price: 599,
        categoryId: bothCat.id,
        showOnWebsite: false,
        websiteCategoryId: webCat.id,
        components: [{ menuItemId: large.id, qty: 1 }],
      },
      'owner',
    );
    expect(store.menu.get(dealId)?.showOnWebsite).toBe(false);
    expect(store.menu.get(dealId)?.websiteCategoryId).toBe(webCat.id);

    // Deleting the WEBSITE_ONLY category clears dangling websiteCategoryId on all linked items
    await deleteCategory(webCat.id, 'owner');
    expect(store.menu.get(zingerId)?.websiteCategoryId).toBeUndefined();
    expect(store.menu.get(large.id)?.websiteCategoryId).toBeUndefined();
    expect(store.menu.get(dealId)?.websiteCategoryId).toBeUndefined();
  });
});
