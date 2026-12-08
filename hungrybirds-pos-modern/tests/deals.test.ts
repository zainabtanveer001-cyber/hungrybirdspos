import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CartItem,
  Category,
  Customer,
  InventoryItem,
  MenuItem,
  OnlineOrder,
  Recipe,
  Sale,
} from '../src/lib/db/types';

interface DealTestStore {
  categories: Map<string, Category>;
  menu: Map<string, MenuItem>;
  recipes: Array<Recipe & { id: number }>;
  inventory: Map<string, InventoryItem>;
  customers: Map<string, Customer>;
  sales: Map<number, Sale>;
  deliveries: Map<number, Record<string, unknown>>;
  auditLogs: Array<Record<string, unknown>>;
  nextRecipeId: number;
  activeTxTables: Set<unknown> | null;
}

const { store, tableTokens, pushMenuSpy, pushCategorySpy, pushSaleSpy, pushStockSpy, deleteSaleSpy } =
  vi.hoisted(() => {
    const tokens = {
      categories: { table: 'categories' },
      menu: { table: 'menu' },
      recipes: { table: 'recipes' },
      inventory: { table: 'inventory' },
      customers: { table: 'customers' },
      sales: { table: 'sales' },
      deliveries: { table: 'deliveries' },
      auditLogs: { table: 'auditLogs' },
    };

    const assertScope = (active: Set<unknown> | null, token: unknown, name: string) => {
      if (active && !active.has(token)) {
        throw new Error(`NotFoundError: Table "${name}" is not included in active Dexie transaction!`);
      }
    };

    return {
      tableTokens: tokens,
      store: {
        categories: new Map<string, Category>(),
        menu: new Map<string, MenuItem>(),
        recipes: [],
        inventory: new Map<string, InventoryItem>(),
        customers: new Map<string, Customer>(),
        sales: new Map<number, Sale>(),
        deliveries: new Map<number, Record<string, unknown>>(),
        auditLogs: [],
        nextRecipeId: 1,
        activeTxTables: null,
        assertScope,
      } as DealTestStore & { assertScope: typeof assertScope },
      pushMenuSpy: vi.fn(),
      pushCategorySpy: vi.fn(),
      pushSaleSpy: vi.fn(),
      pushStockSpy: vi.fn(),
      deleteSaleSpy: vi.fn(),
    };
  });

vi.mock('../src/lib/db', () => {
  const categories = {
    ...tableTokens.categories,
    toArray: async () => {
      store.assertScope(store.activeTxTables, categories, 'categories');
      return [...store.categories.values()];
    },
  };
  const menu = {
    ...tableTokens.menu,
    get: async (id: string) => {
      store.assertScope(store.activeTxTables, menu, 'menu');
      return store.menu.get(id);
    },
    put: async (row: MenuItem) => {
      store.assertScope(store.activeTxTables, menu, 'menu');
      store.menu.set(row.id, { ...row });
      return row.id;
    },
    delete: async (id: string) => {
      store.assertScope(store.activeTxTables, menu, 'menu');
      store.menu.delete(id);
    },
    toArray: async () => {
      store.assertScope(store.activeTxTables, menu, 'menu');
      return [...store.menu.values()];
    },
  };
  const recipes = {
    ...tableTokens.recipes,
    toArray: async () => {
      store.assertScope(store.activeTxTables, recipes, 'recipes');
      return [...store.recipes];
    },
    bulkAdd: async (rows: Recipe[]) => {
      store.assertScope(store.activeTxTables, recipes, 'recipes');
      for (const r of rows) {
        store.recipes.push({ ...r, id: store.nextRecipeId++ });
      }
    },
    where: (field: string) => ({
      equals: (value: string) => ({
        toArray: async () => {
          store.assertScope(store.activeTxTables, recipes, 'recipes');
          return store.recipes.filter((r) => (r as unknown as Record<string, unknown>)[field] === value);
        },
        delete: async () => {
          store.assertScope(store.activeTxTables, recipes, 'recipes');
          store.recipes = store.recipes.filter(
            (r) => (r as unknown as Record<string, unknown>)[field] !== value,
          );
        },
      }),
    }),
  };
  const inventory = {
    ...tableTokens.inventory,
    get: async (id: string) => {
      store.assertScope(store.activeTxTables, inventory, 'inventory');
      return store.inventory.get(id);
    },
    update: async (id: string, patch: Partial<InventoryItem>) => {
      store.assertScope(store.activeTxTables, inventory, 'inventory');
      const cur = store.inventory.get(id);
      if (cur) store.inventory.set(id, { ...cur, ...patch });
      return cur ? 1 : 0;
    },
    toArray: async () => {
      store.assertScope(store.activeTxTables, inventory, 'inventory');
      return [...store.inventory.values()];
    },
  };
  const customers = {
    ...tableTokens.customers,
    get: async (id: string) => {
      store.assertScope(store.activeTxTables, customers, 'customers');
      return store.customers.get(id);
    },
    put: async (row: Customer) => {
      store.assertScope(store.activeTxTables, customers, 'customers');
      store.customers.set(row.id, { ...row });
      return row.id;
    },
  };
  const sales = {
    ...tableTokens.sales,
    get: async (id: number) => {
      store.assertScope(store.activeTxTables, sales, 'sales');
      return store.sales.get(id);
    },
    add: async (row: Sale) => {
      store.assertScope(store.activeTxTables, sales, 'sales');
      const keys = [...store.sales.keys()];
      const id = row.id ?? (keys.length ? Math.max(...keys) + 1 : 1);
      store.sales.set(id, { ...row, id });
      return id;
    },
    update: async (id: number, patch: Partial<Sale>) => {
      store.assertScope(store.activeTxTables, sales, 'sales');
      const cur = store.sales.get(id);
      if (!cur) return 0;
      store.sales.set(id, { ...cur, ...patch });
      return 1;
    },
    delete: async (id: number) => {
      store.assertScope(store.activeTxTables, sales, 'sales');
      store.sales.delete(id);
    },
    toArray: async () => {
      store.assertScope(store.activeTxTables, sales, 'sales');
      return [...store.sales.values()];
    },
  };
  const deliveries = {
    ...tableTokens.deliveries,
    add: async (row: Record<string, unknown>) => {
      store.assertScope(store.activeTxTables, deliveries, 'deliveries');
      const id = store.deliveries.size + 1;
      store.deliveries.set(id, { ...row, id });
      return id;
    },
    where: (field: string) => ({
      equals: (value: unknown) => ({
        delete: async () => {
          store.assertScope(store.activeTxTables, deliveries, 'deliveries');
          for (const [k, v] of store.deliveries.entries()) {
            if (v[field] === value) store.deliveries.delete(k);
          }
        },
      }),
    }),
  };
  const auditLogs = {
    ...tableTokens.auditLogs,
    add: async (row: Record<string, unknown>) => {
      store.auditLogs.push(row);
      return store.auditLogs.length;
    },
  };

  return {
    db: {
      categories,
      menu,
      recipes,
      inventory,
      customers,
      sales,
      deliveries,
      auditLogs,
      transaction: async (...args: unknown[]) => {
        const fn = args[args.length - 1] as () => Promise<unknown>;
        const rawTables = args.slice(1, -1);
        const scoped = new Set<unknown>();
        for (const entry of rawTables) {
          if (Array.isArray(entry)) {
            for (const sub of entry) scoped.add(sub);
          } else {
            scoped.add(entry);
          }
        }
        const prev = store.activeTxTables;
        store.activeTxTables = scoped;
        try {
          return await fn();
        } finally {
          store.activeTxTables = prev;
        }
      },
    },
  };
});

vi.mock('../src/lib/sync', () => ({
  pushMenu: pushMenuSpy,
  pushCategory: pushCategorySpy,
  pushSale: pushSaleSpy,
  pushStock: pushStockSpy,
  deleteSale: deleteSaleSpy,
}));

import { calculateCartTotals } from '../src/lib/cart';
import { computeSaleCategoryShares } from '../src/lib/categoryAnalytics';
import {
  computeDealMetrics,
  dealPriceFromDiscountPercent,
  dealPriceFromDiscountRs,
} from '../src/lib/deals';
import { bindExistingMenuItems, deleteMenuItem, saveDealItem } from '../src/lib/menu';
import { deriveOnlineOrderCharges, resolveOrderToCart } from '../src/lib/onlineOrders';
import { computeRefund, recordRefund } from '../src/lib/refunds';
import { recordSale, reopenSale, verifyStock } from '../src/lib/sales';
import { computeSaleLiveCost, computeShiftUsage } from '../src/lib/shift';

const BASE_CHARGES = {
  orderType: 'DINE_IN' as const,
  discountPercent: 0,
  deliveryCharge: 0,
  packingCharge: 0,
  taxPercent: 0,
  otherCharge: 0,
  loyaltyPoints: 0,
};

function seedCatalog() {
  store.categories.set('cat_burgers', { id: 'cat_burgers', name: 'Burgers' });
  store.categories.set('cat_pizza', { id: 'cat_pizza', name: 'Pizza' });
  store.categories.set('cat_drinks', { id: 'cat_drinks', name: 'Drinks' });
  store.categories.set('cat_deals', { id: 'cat_deals', name: 'Deals' });

  store.inventory.set('inv_bun', { id: 'inv_bun', name: 'Burger Bun', stock: 50, unit: 'pcs', cost: 40 });
  store.inventory.set('inv_patty', { id: 'inv_patty', name: 'Zinger Fillet', stock: 50, unit: 'pcs', cost: 160 });
  store.inventory.set('inv_dough', { id: 'inv_dough', name: 'Pizza Dough', stock: 20, unit: 'kg', cost: 500 });
  store.inventory.set('inv_cheese', { id: 'inv_cheese', name: 'Mozzarella', stock: 10, unit: 'kg', cost: 1600 });
  store.inventory.set('inv_fish', { id: 'inv_fish', name: 'Raw Fish', stock: 15, unit: 'kg', cost: 900 });

  store.menu.set('m_zinger', { id: 'm_zinger', categoryId: 'cat_burgers', name: 'Zinger Burger', price: 600 });
  store.menu.set('m_pizza_l', {
    id: 'm_pizza_l',
    categoryId: 'cat_pizza',
    name: 'Tikka Pizza - Large',
    price: 1500,
    variantGroupId: 'VGRP_1',
    variantGroupName: 'Tikka Pizza',
    variantLabel: 'Large',
  });
  store.menu.set('m_drink', { id: 'm_drink', categoryId: 'cat_drinks', name: '1.5L Drink', price: 250 });
  store.menu.set('m_fish', {
    id: 'm_fish',
    categoryId: 'cat_pizza',
    name: 'Grilled Fish',
    price: 1800,
    soldByWeight: true,
  });

  // Zinger cost = 1*40 + 1*160 = 200
  store.recipes.push(
    { id: store.nextRecipeId++, menuItemId: 'm_zinger', inventoryId: 'inv_bun', qtyRequired: 1 },
    { id: store.nextRecipeId++, menuItemId: 'm_zinger', inventoryId: 'inv_patty', qtyRequired: 1 },
    // Tikka Pizza - Large cost = 0.5*500 + 0.25*1600 = 250 + 400 = 650
    { id: store.nextRecipeId++, menuItemId: 'm_pizza_l', inventoryId: 'inv_dough', qtyRequired: 0.5 },
    { id: store.nextRecipeId++, menuItemId: 'm_pizza_l', inventoryId: 'inv_cheese', qtyRequired: 0.25 },
    // Fish cost = 1*900 = 900 per kg
    { id: store.nextRecipeId++, menuItemId: 'm_fish', inventoryId: 'inv_fish', qtyRequired: 1 },
    // Intentionally leave m_drink without a recipe to test missing-recipe notice
  );
}

describe('Custom Deals / Combos', () => {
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
    store.activeTxTables = null;
    pushMenuSpy.mockReset();
    pushCategorySpy.mockReset();
    pushSaleSpy.mockReset();
    pushStockSpy.mockReset();
    deleteSaleSpy.mockReset();
    seedCatalog();
  });

  it('computes live cost, break-even max discount, target margin max discount, missing-recipe notice, and pricing sync', () => {
    const comps = [
      { menuItemId: 'm_zinger', name: 'Zinger Burger', qty: 2 }, // reg 1200, cost 400
      { menuItemId: 'm_pizza_l', name: 'Tikka Pizza - Large', qty: 1 }, // reg 1500, cost 650
      { menuItemId: 'm_drink', name: '1.5L Drink', qty: 1 }, // reg 250, no recipe (cost 0)
    ];

    // Regular = 2950, COGS = 1050, Max break-even discount = 1900 (64.4%)
    // At 25% target margin: targetMinPrice = 1050 / 0.75 = 1400, maxTargetDiscountRs = 1550 (52.5%)
    const healthy = computeDealMetrics(comps, store.menu, store.recipes, store.inventory, 2360, 25);
    expect(healthy.regularTotal).toBe(2950);
    expect(healthy.ingredientCost).toBe(1050);
    expect(healthy.missingRecipeNames).toEqual(['1.5L Drink']);
    expect(healthy.maxBreakEvenDiscountRs).toBe(1900);
    expect(healthy.maxBreakEvenDiscountPercent).toBe(64.4);
    expect(healthy.targetMinPrice).toBe(1400);
    expect(healthy.maxTargetDiscountRs).toBe(1550);
    expect(healthy.maxTargetDiscountPercent).toBe(52.5);
    expect(healthy.savingsRs).toBe(590);
    expect(healthy.savingsPercent).toBe(20);
    expect(healthy.netProfit).toBe(1310);
    expect(healthy.marginPercent).toBe(55.5);
    expect(healthy.status).toBe('healthy');

    // Selling below target margin (e.g. Rs 1,300 -> margin 19.2% < 25%) flags low_margin
    const lowMargin = computeDealMetrics(comps, store.menu, store.recipes, store.inventory, 1300, 25);
    expect(lowMargin.status).toBe('low_margin');
    expect(lowMargin.netProfit).toBe(250);

    // Selling at or below COGS (Rs 1,050) flags loss
    const loss = computeDealMetrics(comps, store.menu, store.recipes, store.inventory, 1000, 25);
    expect(loss.status).toBe('loss');
    expect(loss.netProfit).toBe(-50);

    // Sync helpers
    expect(dealPriceFromDiscountRs(2950, 590)).toBe(2360);
    expect(dealPriceFromDiscountPercent(2950, 20)).toBe(2360);

    // Weighted item inside deal scales price and cost by weightKg
    const fishMetrics = computeDealMetrics(
      [{ menuItemId: 'm_fish', name: 'Grilled Fish', qty: 1, weightKg: 0.5 }],
      store.menu,
      store.recipes,
      store.inventory,
      750,
      25,
    );
    expect(fishMetrics.regularTotal).toBe(900);
    expect(fishMetrics.ingredientCost).toBe(450);
    expect(fishMetrics.netProfit).toBe(300);
  });

  it('saves deals with fallback snapshots, auto-description, no duplicate deal recipes, and prevents nesting/binding', async () => {
    const dealId = await saveDealItem(
      {
        name: 'Family Deal 1',
        price: 2200,
        categoryId: 'cat_deals',
        components: [
          { menuItemId: 'm_zinger', qty: 1 },
          { menuItemId: 'm_zinger', qty: 1 }, // merges duplicate selections -> qty 2
          { menuItemId: 'm_pizza_l', qty: 1 },
        ],
      },
      'owner',
    );

    const saved = store.menu.get(dealId);
    expect(saved).toBeDefined();
    expect(saved?.isDeal).toBe(true);
    expect(saved?.regularPrice).toBe(2700); // 2*600 + 1500
    expect(saved?.description).toBe('Includes: 2x Zinger Burger, 1x Tikka Pizza - Large');
    expect(saved?.dealItems).toHaveLength(2);
    expect(saved?.dealItems?.[0]).toMatchObject({
      menuItemId: 'm_zinger',
      qty: 2,
      fallbackRecipes: [
        { inventoryId: 'inv_bun', qtyRequired: 1 },
        { inventoryId: 'inv_patty', qtyRequired: 1 },
      ],
    });
    expect(store.recipes.filter((r) => r.menuItemId === dealId)).toHaveLength(0);
    expect(pushMenuSpy).toHaveBeenCalledWith(dealId);

    // Reject nesting a deal inside another deal
    await expect(
      saveDealItem(
        {
          name: 'Bad Nested Deal',
          price: 2000,
          categoryId: 'cat_deals',
          components: [{ menuItemId: dealId, qty: 1 }],
        },
        'owner',
      ),
    ).rejects.toThrow(/cannot include other deals/i);

    // Reject binding a deal into a variant card
    await expect(
      bindExistingMenuItems(
        {
          groupName: 'Combined',
          categoryId: 'cat_deals',
          items: [
            { id: dealId, label: 'D1' },
            { id: 'm_zinger', label: 'D2' },
          ],
        },
        'owner',
      ),
    ).rejects.toThrow(/custom deal/i);
  });

  it('Risk 2: excludes deals from bill-wide % discounts across cart, refunds, category shares, and online orders', () => {
    const dealLine: CartItem = {
      id: 'deal_1',
      menuItemId: 'deal_1',
      name: 'Family Deal 1',
      price: 2000,
      qty: 1,
      categoryId: 'cat_deals',
      isDeal: true,
      dealItems: [{ menuItemId: 'm_zinger', name: 'Zinger Burger', qty: 2 }],
    };
    const colaLine: CartItem = {
      id: 'm_drink',
      menuItemId: 'm_drink',
      name: '1.5L Drink',
      price: 150,
      qty: 2,
      categoryId: 'cat_drinks',
    };

    // Deals-only cart with 20% discount applies 0 order discount; loyalty still deducts as cash credit.
    const dealsOnly = calculateCartTotals([dealLine], {
      ...BASE_CHARGES,
      discountPercent: 20,
      loyaltyPoints: 100,
    });
    expect(dealsOnly.subtotal).toBe(2000);
    expect(dealsOnly.discountableSubtotal).toBe(0);
    expect(dealsOnly.discountAmount).toBe(0);
    expect(dealsOnly.loyaltyDiscount).toBe(100);
    expect(dealsOnly.grandTotal).toBe(1900);

    // Mixed cart with 10% discount only discounts regular items (Rs 300 * 10% = Rs 30).
    const mixed = calculateCartTotals([dealLine, colaLine], {
      ...BASE_CHARGES,
      discountPercent: 10,
    });
    expect(mixed.subtotal).toBe(2300);
    expect(mixed.discountableSubtotal).toBe(300);
    expect(mixed.discountAmount).toBe(30);
    expect(mixed.grandTotal).toBe(2270);

    const mixedSale: Sale = {
      id: 77,
      timestamp: new Date().toISOString(),
      orderType: 'DINE_IN',
      serverUser: 'cashier',
      items: [dealLine, colaLine],
      subtotal: 2300,
      discountPercent: 10,
      discountAmount: 30,
      deliveryCharge: 0,
      packingCharge: 0,
      taxPercent: 0,
      taxAmount: 0,
      otherCharge: 0,
      total: 2270,
      payments: [{ method: 'Cash', amount: 2270 }],
      totalReceived: 2270,
      totalChange: 0,
    };

    // Partial refund: deal refunds full Rs 2,000; 1 drink refunds Rs 135 (10% off 150).
    expect(computeRefund(mixedSale, [{ index: 0, qty: 1 }]).amount).toBe(2000);
    expect(computeRefund(mixedSale, [{ index: 1, qty: 1 }]).amount).toBe(135);

    // Category shares allocate Rs 2,000 net to Deals and Rs 270 net to Drinks.
    const catMap = new Map([...store.categories.values()].map((c) => [c.id, c.name]));
    const shares = computeSaleCategoryShares(mixedSale, store.menu, catMap);
    expect(shares).toEqual([
      { categoryId: 'cat_deals', categoryName: 'Deals', unitsSold: 1, grossRevenue: 2000, netRevenue: 2000 },
      { categoryId: 'cat_drinks', categoryName: 'Drinks', unitsSold: 2, grossRevenue: 300, netRevenue: 270 },
    ]);

    // Website online order charges reconstruction aligns with deal exclusion.
    const websiteOrder: OnlineOrder = {
      createdAt: new Date().toISOString(),
      orderType: 'DELIVERY',
      customer: { name: 'Sara', phone: '03001112233' },
      items: [dealLine, colaLine],
      discountPercent: 10,
      deliveryCharge: 150,
      total: 2420,
      status: 'ACCEPTED',
    };
    expect(deriveOnlineOrderCharges([dealLine, colaLine], websiteOrder)).toMatchObject({
      discountPercent: 10,
      deliveryCharge: 150,
    });
  });

  it('Risk 3 + End-to-End: verifies, deducts, updates live when component recipes change, refunds, reopens cleanly, and falls back after dish deletion', async () => {
    const dealId = await saveDealItem(
      {
        name: 'Combo Box',
        price: 1900,
        categoryId: 'cat_deals',
        components: [
          { menuItemId: 'm_zinger', qty: 2 },
          { menuItemId: 'm_pizza_l', qty: 1 },
        ],
      },
      'owner',
    );
    const dealMenu = store.menu.get(dealId)!;

    // 1. Live edit Zinger recipe AFTER creating the deal: bun 1 -> 2 pcs per burger!
    const zingerBunRecipe = store.recipes.find(
      (r) => r.menuItemId === 'm_zinger' && r.inventoryId === 'inv_bun',
    )!;
    zingerBunRecipe.qtyRequired = 2;

    const dealCartLine: CartItem = {
      id: dealMenu.id,
      menuItemId: dealMenu.id,
      name: dealMenu.name,
      price: dealMenu.price,
      qty: 2, // 2 deals => 4 Zingers (8 buns, 4 patties) + 2 Large Pizzas (1 kg dough, 0.5 kg cheese)
      isDeal: true,
      dealItems: dealMenu.dealItems,
    };

    expect(await verifyStock([dealCartLine])).toBeNull();
    // 15 deals -> 60 Zingers -> 120 buns > 50 in stock -> triggers stock guard!
    expect(await verifyStock([{ ...dealCartLine, qty: 15 }])).toContain('Burger Bun');

    // Also test resolveOrderToCart for online deal orders
    const onlineCart = await resolveOrderToCart({
      createdAt: new Date().toISOString(),
      customer: { name: 'Ali' },
      orderType: 'DELIVERY',
      items: [{ id: dealId, menuItemId: dealId, name: dealMenu.name, price: 1900, qty: 1 }],
      total: 1900,
      status: 'ACCEPTED',
    });
    expect(onlineCart[0].isDeal).toBe(true);
    expect(onlineCart[0].dealItems).toHaveLength(2);

    // 2. Complete sale (with strict Dexie transaction scope checks)
    const saleId = await recordSale({
      items: [dealCartLine],
      orderType: 'DINE_IN',
      serverUser: 'cashier',
      subtotal: 3800,
      discountPercent: 0,
      discountAmount: 0,
      deliveryCharge: 0,
      packingCharge: 0,
      taxPercent: 0,
      taxAmount: 0,
      otherCharge: 0,
      total: 3800,
      payments: [{ method: 'Cash', amount: 3800 }],
    });

    expect(store.inventory.get('inv_bun')?.stock).toBe(42); // 50 - 8
    expect(store.inventory.get('inv_patty')?.stock).toBe(46); // 50 - 4
    expect(store.inventory.get('inv_dough')?.stock).toBe(19); // 20 - 1
    expect(store.inventory.get('inv_cheese')?.stock).toBe(9.5); // 10 - 0.5

    // Live COGS uses updated Zinger recipe:
    // Per deal: 4 buns (160) + 2 patties (320) + 0.5 dough (250) + 0.25 cheese (400) = 1130; x2 deals = 2260
    const recordedSale = store.sales.get(saleId)!;
    expect(computeSaleLiveCost(recordedSale, store.recipes, store.inventory, store.menu)).toBeCloseTo(2260, 4);
    const shiftUsage = computeShiftUsage(
      [recordedSale],
      store.recipes,
      [...store.inventory.values()],
      {},
      store.menu,
    );
    expect(shiftUsage.consumedCost).toBeCloseTo(2260, 4);

    // 3. Delete Zinger Burger from the menu, then test partial refund of 1 deal (should use Zinger's fallbackSnapshot!)
    await deleteMenuItem('m_zinger', 'owner', true);
    expect(store.menu.has('m_zinger')).toBe(false);

    // Partial refund of 1 deal restores: 1*2=2 buns (fallback was 1 bun/burger when deal saved!), 2 patties, 0.5 dough, 0.25 cheese
    const refund = await recordRefund(saleId, [{ index: 0, qty: 1 }], 'Wrong order', 'owner');
    expect(refund).toEqual({ amount: 1900, status: 'PARTIAL' });
    expect(store.inventory.get('inv_bun')?.stock).toBe(44); // 42 + 2 fallback buns
    expect(store.inventory.get('inv_patty')?.stock).toBe(48); // 46 + 2
    expect(store.inventory.get('inv_dough')?.stock).toBe(19.5); // 19 + 0.5
    expect(store.inventory.get('inv_cheese')?.stock).toBe(9.75); // 9.5 + 0.25

    // 4. Reopen/void the remaining 1 deal on the sale cleanly (verifies db.menu tx scope, archival retention & remaining restoration)
    const updatedSale = store.sales.get(saleId)!;
    await reopenSale(updatedSale, 'owner');
    const archived = store.sales.get(saleId);
    expect(archived?.voided).toBe(true);
    expect(archived?.voidReason).toBe('REPLACED_BY_EDIT');
    expect(store.inventory.get('inv_bun')?.stock).toBe(46); // +2 fallback
    expect(store.inventory.get('inv_patty')?.stock).toBe(50);
    expect(store.inventory.get('inv_dough')?.stock).toBe(20);
    expect(store.inventory.get('inv_cheese')?.stock).toBe(10);
  });
});
