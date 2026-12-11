import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Category, InventoryItem, MenuItem, Recipe, Sale } from '../src/lib/db/types';

interface VariantTestStore {
  categories: Map<string, Category>;
  menu: Map<string, MenuItem>;
  recipes: Array<Recipe & { id: number }>;
  inventory: Map<string, InventoryItem>;
  customers: Map<string, any>;
  sales: Map<number, Sale>;
  deliveries: Map<number, any>;
  auditLogs: any[];
  nextRecipeId: number;
}

const { store, pushMenuSpy, pushCategorySpy, pushSaleSpy, pushStockSpy, deleteSaleSpy } = vi.hoisted(() => ({
  store: {
    categories: new Map<string, Category>(),
    menu: new Map<string, MenuItem>(),
    recipes: [],
    inventory: new Map<string, InventoryItem>(),
    customers: new Map<string, any>(),
    sales: new Map<number, Sale>(),
    deliveries: new Map<number, any>(),
    auditLogs: [],
    nextRecipeId: 1,
  } as VariantTestStore,
  pushMenuSpy: vi.fn(),
  pushCategorySpy: vi.fn(),
  pushSaleSpy: vi.fn(),
  pushStockSpy: vi.fn(),
  deleteSaleSpy: vi.fn(),
}));

vi.mock('../src/lib/db', () => ({
  db: {
    categories: {
      get: async (id: string) => store.categories.get(id),
      put: async (row: Category) => {
        store.categories.set(row.id, { ...row });
        return row.id;
      },
      toArray: async () => [...store.categories.values()],
    },
    menu: {
      get: async (id: string) => store.menu.get(id),
      put: async (row: MenuItem) => {
        store.menu.set(row.id, { ...row });
        return row.id;
      },
      delete: async (id: string) => {
        store.menu.delete(id);
      },
      toArray: async () => [...store.menu.values()],
    },
    recipes: {
      toArray: async () => [...store.recipes],
      bulkAdd: async (rows: Recipe[]) => {
        for (const r of rows) {
          store.recipes.push({ ...r, id: store.nextRecipeId++ });
        }
      },
      where: (field: string) => ({
        equals: (value: string) => ({
          toArray: async () => store.recipes.filter((r: any) => r[field] === value),
          delete: async () => {
            store.recipes = store.recipes.filter((r: any) => r[field] !== value);
          },
        }),
      }),
    },
    inventory: {
      get: async (id: string) => store.inventory.get(id),
      update: async (id: string, patch: Partial<InventoryItem>) => {
        const cur = store.inventory.get(id);
        if (cur) store.inventory.set(id, { ...cur, ...patch });
      },
      toArray: async () => [...store.inventory.values()],
    },
    customers: {
      get: async (id: string) => store.customers.get(id),
      put: async (row: any) => store.customers.set(row.id, { ...row }),
    },
    sales: {
      get: async (id: number) => store.sales.get(id),
      add: async (row: Sale) => {
        const keys = [...store.sales.keys()];
        const id = row.id ?? (keys.length ? Math.max(...keys) + 1 : 1);
        store.sales.set(id, { ...row, id });
        return id;
      },
      toArray: async () => [...store.sales.values()],
    },
    deliveries: {
      add: async (row: any) => {
        const id = store.deliveries.size + 1;
        store.deliveries.set(id, { ...row, id });
        return id;
      },
    },
    auditLogs: {
      add: async (row: any) => {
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
  pushMenu: pushMenuSpy,
  pushCategory: pushCategorySpy,
  pushSale: pushSaleSpy,
  pushStock: pushStockSpy,
  deleteSale: deleteSaleSpy,
}));

import {
  buildMenuCards,
  getDistinctVariantImages,
  inferCommonGroupName,
  inferVariantLabel,
} from '../src/lib/variants';
import {
  bindExistingMenuItems,
  resolveVariantImageUrl,
  saveVariantGroup,
  unbindVariantGroup,
  unbindVariantItem,
} from '../src/lib/menu';
import { recordSale, restoreInventory, verifyStock } from '../src/lib/sales';
import { computeSaleLiveCost, computeShiftUsage } from '../src/lib/shift';

describe('bound multi-variant menu items and per-variant recipe deductions', () => {
  beforeEach(() => {
    store.categories.clear();
    store.menu.clear();
    store.recipes = [];
    store.inventory.clear();
    store.customers.clear();
    store.sales.clear();
    store.deliveries.clear();
    store.auditLogs = [];
    store.nextRecipeId = 1;
    pushMenuSpy.mockReset();
    pushCategorySpy.mockReset();
    pushSaleSpy.mockReset();
    pushStockSpy.mockReset();
    deleteSaleSpy.mockReset();

    store.categories.set('cat_pizza', { id: 'cat_pizza', name: 'Pizza' });
    store.inventory.set('inv_dough', { id: 'inv_dough', name: 'Pizza Dough', stock: 10, unit: 'kg', cost: 400 });
    store.inventory.set('inv_cheese', { id: 'inv_cheese', name: 'Mozzarella', stock: 5, unit: 'kg', cost: 1600 });
  });

  it('groups 4 variants into one ordered POS card, searches group or option labels, and downgrades 1-member groups', () => {
    const items: MenuItem[] = [
      { id: 'v4', categoryId: 'cat_pizza', name: 'Tikka Pizza - XL', price: 1900, variantGroupId: 'G1', variantGroupName: 'Tikka Pizza', variantLabel: 'XL', variantOrder: 3 },
      { id: 'v2', categoryId: 'cat_pizza', name: 'Tikka Pizza - Medium', price: 1100, variantGroupId: 'G1', variantGroupName: 'Tikka Pizza', variantLabel: 'Medium', variantOrder: 1 },
      { id: 'solo', categoryId: 'cat_pizza', name: 'Garlic Bread', price: 350, variantGroupId: 'ORPHAN_1', variantGroupName: 'Solo' },
      { id: 'v1', categoryId: 'cat_pizza', name: 'Tikka Pizza - Small', price: 700, variantGroupId: 'G1', variantGroupName: 'Tikka Pizza', variantLabel: 'Small', variantOrder: 0 },
      { id: 'v3', categoryId: 'cat_pizza', name: 'Tikka Pizza - Large', price: 1500, variantGroupId: 'G1', variantGroupName: 'Tikka Pizza', variantLabel: 'Large', variantOrder: 2 },
    ];

    const cards = buildMenuCards(items);
    expect(cards).toHaveLength(2);
    expect(cards[0]).toMatchObject({
      kind: 'group',
      groupId: 'G1',
      name: 'Tikka Pizza',
      minPrice: 700,
      maxPrice: 1900,
    });
    if (cards[0].kind === 'group') {
      expect(cards[0].variants.map((v) => v.variantLabel)).toEqual(['Small', 'Medium', 'Large', 'XL']);
    }
    expect(cards[1]).toMatchObject({ kind: 'single', item: { id: 'solo' } });

    expect(buildMenuCards(items, 'tikka')).toHaveLength(1);
    expect(buildMenuCards(items, 'xl')).toHaveLength(1);
    expect(buildMenuCards(items, 'garlic')).toHaveLength(1);
  });

  it('infers shared card names and clean option labels across naming conventions', () => {
    expect(
      inferCommonGroupName(['Tikka Pizza Small', 'Tikka Pizza - Medium', 'Tikka Pizza (Large)']),
    ).toBe('Tikka Pizza');
    expect(inferVariantLabel('Tikka Pizza Small', 'Tikka Pizza')).toBe('Small');
    expect(inferVariantLabel('Tikka Pizza - XL', 'Tikka Pizza')).toBe('XL');
    expect(inferVariantLabel('Large Tikka Pizza', 'Tikka Pizza')).toBe('Large');
    expect(inferVariantLabel('Tikka Pizza (Medium)', 'Tikka Pizza')).toBe('Medium');
  });

  it('saves 4 variants with distinct IDs, separate recipes, shared vs custom modifiers, and unbinds removed variants safely', async () => {
    const sharedModifiers = [
      { id: 'M_CRUST', name: 'Crust', required: false, multiple: false, options: [{ name: 'Stuffed Crust', price: 150 }] },
    ];
    const xlCustomModifiers = [
      { id: 'M_CRUST', name: 'Crust', required: false, multiple: false, options: [{ name: 'Stuffed Crust', price: 250 }] },
    ];

    const created = await saveVariantGroup(
      {
        groupName: 'Tikka Pizza',
        categoryId: 'cat_pizza',
        sharedModifierGroups: sharedModifiers,
        variants: [
          { label: 'Small', price: 700, recipes: [{ inventoryId: 'inv_dough', qtyRequired: 0.2 }, { inventoryId: 'inv_cheese', qtyRequired: 0.1 }] },
          { label: 'Medium', price: 1100, recipes: [{ inventoryId: 'inv_dough', qtyRequired: 0.3 }, { inventoryId: 'inv_cheese', qtyRequired: 0.15 }] },
          { label: 'Large', price: 1500, recipes: [{ inventoryId: 'inv_dough', qtyRequired: 0.45 }, { inventoryId: 'inv_cheese', qtyRequired: 0.25 }] },
          {
            label: 'XL',
            price: 1900,
            recipes: [{ inventoryId: 'inv_dough', qtyRequired: 0.6 }, { inventoryId: 'inv_cheese', qtyRequired: 0.35 }],
            useCustomModifiers: true,
            modifierGroups: xlCustomModifiers,
          },
        ],
      },
      'owner',
    );

    expect(new Set(created.itemIds).size).toBe(4);
    expect(pushMenuSpy).toHaveBeenCalledTimes(4);

    const [smallId, mediumId, largeId, xlId] = created.itemIds;
    expect(store.menu.get(smallId)?.name).toBe('Tikka Pizza - Small');
    expect(store.menu.get(smallId)?.modifierGroups?.[0].options[0].price).toBe(150);
    expect(store.menu.get(xlId)?.modifierGroups?.[0].options[0].price).toBe(250);
    expect(store.menu.get(xlId)?.useCustomModifiers).toBe(true);
    expect(store.recipes.filter((r) => r.menuItemId === smallId)).toHaveLength(2);
    expect(store.recipes.filter((r) => r.menuItemId === largeId)).toHaveLength(2);

    // Edit group removing XL -> XL should be unbound cleanly while keeping its recipe, not deleted
    pushMenuSpy.mockReset();
    await saveVariantGroup(
      {
        groupId: created.groupId,
        groupName: 'Chicken Tikka Pizza',
        categoryId: 'cat_pizza',
        sharedModifierGroups: sharedModifiers,
        variants: [
          { id: smallId, label: 'Small', price: 750, recipes: [{ inventoryId: 'inv_dough', qtyRequired: 0.2 }] },
          { id: mediumId, label: 'Medium', price: 1150, recipes: [{ inventoryId: 'inv_dough', qtyRequired: 0.3 }] },
          { id: largeId, label: 'Large', price: 1550, recipes: [{ inventoryId: 'inv_dough', qtyRequired: 0.45 }] },
        ],
      },
      'owner',
    );

    expect(store.menu.get(xlId)).toBeDefined();
    expect(store.menu.get(xlId)?.variantGroupId).toBeUndefined();
    expect(store.recipes.filter((r) => r.menuItemId === xlId)).toHaveLength(2);
    expect(store.menu.get(smallId)?.variantGroupName).toBe('Chicken Tikka Pizza');
    expect(pushMenuSpy).toHaveBeenCalledTimes(4);
  });

  it('binds existing standalone dishes while keeping their names/recipes and rejects weighted items', async () => {
    store.menu.set('M_S', { id: 'M_S', categoryId: 'cat_pizza', name: 'Tikka Pizza Small', price: 700 });
    store.menu.set('M_L', { id: 'M_L', categoryId: 'cat_pizza', name: 'Tikka Pizza Large', price: 1500 });
    store.menu.set('M_FISH', { id: 'M_FISH', categoryId: 'cat_pizza', name: 'Grilled Fish', price: 1800, soldByWeight: true });
    store.recipes.push({ id: store.nextRecipeId++, menuItemId: 'M_S', inventoryId: 'inv_dough', qtyRequired: 0.2 });

    await expect(
      bindExistingMenuItems(
        {
          groupName: 'Seafood',
          categoryId: 'cat_pizza',
          items: [
            { id: 'M_S', label: 'Small' },
            { id: 'M_FISH', label: 'Fish' },
          ],
        },
        'owner',
      ),
    ).rejects.toThrow(/sold by weight/i);

    const groupId = await bindExistingMenuItems(
      {
        groupName: 'Tikka Pizza',
        categoryId: 'cat_pizza',
        items: [
          { id: 'M_S', label: 'Small' },
          { id: 'M_L', label: 'Large' },
        ],
      },
      'owner',
    );

    expect(store.menu.get('M_S')).toMatchObject({
      name: 'Tikka Pizza Small',
      variantGroupId: groupId,
      variantGroupName: 'Tikka Pizza',
      variantLabel: 'Small',
      variantOrder: 0,
    });
    expect(store.recipes.filter((r) => r.menuItemId === 'M_S')).toHaveLength(1);

    // Unbinding one item from a 2-variant group dissolves the last sibling too
    await unbindVariantItem('M_S', 'owner');
    expect(store.menu.get('M_S')?.variantGroupId).toBeUndefined();
    expect(store.menu.get('M_L')?.variantGroupId).toBeUndefined();

    const group2 = await bindExistingMenuItems(
      {
        groupName: 'Tikka Pizza',
        categoryId: 'cat_pizza',
        items: [
          { id: 'M_S', label: 'Small' },
          { id: 'M_L', label: 'Large' },
        ],
      },
      'owner',
    );
    expect(await unbindVariantGroup(group2, 'owner')).toBe(2);
    expect(store.menu.get('M_S')?.variantGroupId).toBeUndefined();
    expect(store.menu.get('M_L')?.variantGroupId).toBeUndefined();
  });

  it('verifies stock, deducts recipes, computes live shift COGS, and restores inventory separately per sold size', async () => {
    const { itemIds } = await saveVariantGroup(
      {
        groupName: 'Tikka Pizza',
        categoryId: 'cat_pizza',
        variants: [
          {
            label: 'Small',
            price: 700,
            recipes: [
              { inventoryId: 'inv_dough', qtyRequired: 0.2 },
              { inventoryId: 'inv_cheese', qtyRequired: 0.1 },
            ],
          },
          {
            label: 'Large',
            price: 1500,
            recipes: [
              { inventoryId: 'inv_dough', qtyRequired: 0.45 },
              { inventoryId: 'inv_cheese', qtyRequired: 0.25 },
            ],
          },
        ],
      },
      'owner',
    );

    const [smallId, largeId] = itemIds;
    const orderLines = [
      { id: smallId, menuItemId: smallId, name: 'Tikka Pizza - Small', price: 700, qty: 1, categoryId: 'cat_pizza' },
      { id: largeId, menuItemId: largeId, name: 'Tikka Pizza - Large', price: 1500, qty: 1, categoryId: 'cat_pizza' },
    ];

    expect(await verifyStock(orderLines)).toBeNull();
    expect(await verifyStock([{ ...orderLines[1], qty: 25 }])).toContain('Pizza Dough');

    const saleId = await recordSale({
      items: orderLines,
      orderType: 'DINE_IN',
      serverUser: 'cashier',
      subtotal: 2200,
      discountPercent: 0,
      discountAmount: 0,
      deliveryCharge: 0,
      packingCharge: 0,
      taxPercent: 0,
      taxAmount: 0,
      otherCharge: 0,
      total: 2200,
      payments: [{ method: 'Cash', amount: 2200 }],
    });

    // Combined deduction: Small (0.2 dough, 0.1 cheese) + Large (0.45 dough, 0.25 cheese)
    expect(store.inventory.get('inv_dough')?.stock).toBe(9.35);
    expect(store.inventory.get('inv_cheese')?.stock).toBe(4.65);

    // Live cost = (0.2 + 0.45) * 400 + (0.1 + 0.25) * 1600 = 260 + 560 = 820
    const sale = store.sales.get(saleId)!;
    expect(computeSaleLiveCost(sale, store.recipes, store.inventory)).toBeCloseTo(820, 4);
    const shiftUsage = computeShiftUsage([sale], store.recipes, [...store.inventory.values()]);
    expect(shiftUsage.consumedCost).toBeCloseTo(820, 4);

    // Void/restore ONLY the Large pizza -> puts back 0.45 dough and 0.25 cheese
    await restoreInventory([orderLines[1]]);
    expect(store.inventory.get('inv_dough')?.stock).toBe(9.8);
    expect(store.inventory.get('inv_cheese')?.stock).toBe(4.9);
  });

  it('preserves and updates independent per-variant photos across bind, save, and edit without clobbering siblings', async () => {
    expect(resolveVariantImageUrl('https://img/row.jpg', 'https://img/old.jpg', 'https://img/group.jpg')).toBe('https://img/row.jpg');
    expect(resolveVariantImageUrl('', 'https://img/old.jpg', 'https://img/group.jpg')).toBe('');
    expect(resolveVariantImageUrl(undefined, 'https://img/old.jpg', 'https://img/group.jpg')).toBe('https://img/old.jpg');
    expect(resolveVariantImageUrl(undefined, '', 'https://img/group.jpg')).toBe('https://img/group.jpg');

    store.menu.set('D1', { id: 'D1', categoryId: 'cat_pizza', name: 'Zinger Roll', price: 350, imageUrl: 'https://img/1.jpg' });
    store.menu.set('D2', { id: 'D2', categoryId: 'cat_pizza', name: 'Behari Roll', price: 400, imageUrl: 'https://img/2.jpg' });
    store.menu.set('D3', { id: 'D3', categoryId: 'cat_pizza', name: 'Malai Roll', price: 450, imageUrl: 'https://img/3.jpg' });
    store.menu.set('D4', { id: 'D4', categoryId: 'cat_pizza', name: 'Tikka Roll', price: 420, imageUrl: 'https://img/4.jpg' });

    const groupId = await bindExistingMenuItems(
      {
        groupName: 'Loaded Rolls',
        categoryId: 'cat_pizza',
        imageUrl: 'https://img/shared-fallback.jpg',
        items: [
          { id: 'D1', label: 'Zinger' },
          { id: 'D2', label: 'Behari' },
          { id: 'D3', label: 'Malai' },
          { id: 'D4', label: 'Tikka' },
        ],
      },
      'owner',
    );

    // Every existing item keeps its own distinct photo instead of being overwritten by shared input.imageUrl
    expect(store.menu.get('D1')?.imageUrl).toBe('https://img/1.jpg');
    expect(store.menu.get('D2')?.imageUrl).toBe('https://img/2.jpg');
    expect(store.menu.get('D3')?.imageUrl).toBe('https://img/3.jpg');
    expect(store.menu.get('D4')?.imageUrl).toBe('https://img/4.jpg');

    // Editing the bound group: price change + single variant update + single variant clear + new variant inheriting group fallback
    const saved = await saveVariantGroup(
      {
        groupId,
        groupName: 'Loaded Rolls',
        categoryId: 'cat_pizza',
        imageUrl: 'https://img/shared-fallback.jpg',
        variants: [
          { id: 'D1', label: 'Zinger', price: 370, recipes: [] }, // undefined row.imageUrl -> keeps existing 1.jpg
          { id: 'D2', label: 'Behari', price: 400, imageUrl: 'https://img/2-updated.jpg', recipes: [] },
          { id: 'D3', label: 'Malai', price: 450, imageUrl: '', recipes: [] }, // explicit removal -> ''
          { id: 'D4', label: 'Tikka', price: 420, imageUrl: 'https://img/4.jpg', recipes: [] },
          { label: 'Arabic', price: 500, recipes: [] }, // brand-new variant with no row.imageUrl -> uses fallback
        ],
      },
      'owner',
    );

    const arabicId = saved.itemIds[4];
    expect(store.menu.get('D1')?.imageUrl).toBe('https://img/1.jpg');
    expect(store.menu.get('D2')?.imageUrl).toBe('https://img/2-updated.jpg');
    expect(store.menu.get('D3')?.imageUrl).toBe('');
    expect(store.menu.get('D4')?.imageUrl).toBe('https://img/4.jpg');
    expect(store.menu.get(arabicId)?.imageUrl).toBe('https://img/shared-fallback.jpg');

    const deduped = getDistinctVariantImages(
      [
        store.menu.get('D1')!,
        store.menu.get('D2')!,
        store.menu.get('D3')!,
        { ...store.menu.get('D4')!, id: 'DUP', imageUrl: 'https://img/1.jpg' },
        store.menu.get('D4')!,
        store.menu.get(arabicId)!,
      ],
      4,
    );
    expect(deduped).toEqual([
      'https://img/1.jpg',
      'https://img/2-updated.jpg',
      'https://img/4.jpg',
      'https://img/shared-fallback.jpg',
    ]);
  });
});
