import { db } from './db';
import { logAudit } from './audit';
import { reverseCustomerSale, upsertCustomer } from './customers';
import { collectLineIngredientRequirements, fetchRecipesForLines } from './deals';
import { collectModifierIngredientUsage } from './modifiers';
import { deleteSale, pushSale, pushStock } from './sync';
import type { CartItem, CustomerInfo, MenuItem, OrderType, PaymentDetail, Sale } from './db/types';

export const MIN_DELIVERY_ORDER = 500;

async function safeLoadMenuMap(): Promise<Map<string, MenuItem>> {
  const list = await Promise.resolve().then(() => db.menu.toArray()).catch(() => []);
  return new Map(list.map((m) => [m.id, m]));
}

export async function verifyStock(items: CartItem[]): Promise<string | null> {
  const menuById = await safeLoadMenuMap();
  const recipes = await fetchRecipesForLines(items, menuById, (id) =>
    db.recipes.where('menuItemId').equals(id).toArray(),
  );
  const requiredByInventory = collectLineIngredientRequirements(items, recipes, menuById, false);

  for (const [inventoryId, modQty] of collectModifierIngredientUsage(items, false)) {
    requiredByInventory.set(inventoryId, (requiredByInventory.get(inventoryId) || 0) + modQty);
  }

  for (const [inventoryId, needed] of requiredByInventory) {
    const ingredient = await db.inventory.get(inventoryId);
    if (!ingredient) continue;
    if ((Number(ingredient.stock) || 0) < needed) {
      return `${ingredient.name} is out of stock or insufficient quantity.`;
    }
  }
  return null;
}

export interface SaleInput {
  items: CartItem[];
  orderType: OrderType;
  tableNumber?: string;
  serverUser: string;
  subtotal: number;
  discountPercent: number;
  discountAmount: number;
  deliveryCharge: number;
  packingCharge: number;
  taxPercent: number;
  taxAmount: number;
  otherCharge: number;
  loyaltyRedeemPoints?: number;
  loyaltyDiscount?: number;
  total: number;
  payments: PaymentDetail[];
  customer?: CustomerInfo;
  deliveryInfo?: CustomerInfo;
  onlineOrderId?: string | null;
  onlineOrderLocalId?: number;
}

/** Commits a sale, deducts recipe-linked stock, opens a delivery row and updates the CRM record. */
export async function recordSale(input: SaleInput): Promise<number> {
  const { onlineOrderLocalId, ...saleInput } = input;
  const [menuList, categoryList] = await Promise.all([
    Promise.resolve().then(() => db.menu.toArray()).catch(() => []),
    Promise.resolve().then(() => db.categories.toArray()).catch(() => []),
  ]);
  const menuById = new Map(menuList.map((m) => [m.id, m]));
  const catNameById = new Map(categoryList.map((c) => [c.id, c.name]));
  const stampedItems: CartItem[] = (saleInput.items || []).map((line) => {
    const liveItem = menuById.get(line.menuItemId || line.id);
    const catId = line.categoryId || liveItem?.categoryId;
    const catName = line.categoryName || (catId ? catNameById.get(catId) : undefined);
    const isDeal = Boolean(line.isDeal || liveItem?.isDeal || line.dealItems?.length || liveItem?.dealItems?.length);
    const dealItems = line.dealItems?.length ? line.dealItems : liveItem?.dealItems;
    if (!catId && !catName && !isDeal && !dealItems?.length) return line;
    return {
      ...line,
      ...(catId ? { categoryId: catId } : {}),
      ...(catName ? { categoryName: catName } : {}),
      ...(isDeal ? { isDeal: true } : {}),
      ...(dealItems?.length ? { dealItems } : {}),
    };
  });

  const payments = saleInput.payments.map((p) => ({
    ...p,
    amount: Number(p.amount) || 0,
    change: p.method === 'Cash' && p.cashGiven != null ? Math.max(0, p.cashGiven - p.amount) : 0,
  }));

  let saleId = 0;
  const touchedStock = new Set<string>();
  await db.transaction('rw', db.sales, db.inventory, db.recipes, db.deliveries, db.customers, async () => {
    const sale: Sale = {
      ...saleInput,
      items: stampedItems,
      payments,
      totalReceived: payments.reduce(
        (sum, p) => sum + (p.method === 'Cash' && p.cashGiven != null ? p.cashGiven : p.amount),
        0,
      ),
      totalChange: payments.reduce((sum, p) => sum + (p.change || 0), 0),
      timestamp: new Date().toISOString(),
    };
    saleId = (await db.sales.add(sale)) as number;

    const saleRecipes = await fetchRecipesForLines(sale.items, menuById, (id) =>
      db.recipes.where('menuItemId').equals(id).toArray(),
    );
    const requiredByInventory = collectLineIngredientRequirements(sale.items, saleRecipes, menuById, false);
    for (const [inventoryId, needed] of requiredByInventory) {
      const ingredient = await db.inventory.get(inventoryId);
      if (!ingredient) continue;
      const nextStock = Math.max(
        0,
        Math.round(((Number(ingredient.stock) || 0) - needed) * 1000) / 1000,
      );
      await db.inventory.update(inventoryId, { stock: nextStock });
      touchedStock.add(inventoryId);
    }

    for (const [inventoryId, modQty] of collectModifierIngredientUsage(sale.items, false)) {
      const ingredient = await db.inventory.get(inventoryId);
      if (!ingredient) continue;
      await db.inventory.update(inventoryId, {
        stock: Math.max(0, (Number(ingredient.stock) || 0) - modQty),
      });
      touchedStock.add(inventoryId);
    }

    if (sale.orderType === 'DELIVERY' && sale.deliveryInfo?.phone) {
      await db.deliveries.add({
        saleId,
        orderTotal: sale.total,
        ...(onlineOrderLocalId !== undefined ? { onlineOrderId: onlineOrderLocalId } : {}),
        ...(sale.onlineOrderId ? { onlineOrderCloudId: sale.onlineOrderId } : {}),
        status: 'PENDING',
        createdAt: sale.timestamp,
        customerName: sale.deliveryInfo.name || '',
        customerPhone: sale.deliveryInfo.phone || '',
        customerAddress: sale.deliveryInfo.address || '',
        deliveryCharge: sale.deliveryCharge,
      });
    }

    const crm = sale.customer?.phone
      ? sale.customer
      : sale.orderType === 'DELIVERY' && sale.deliveryInfo?.phone
        ? sale.deliveryInfo
        : undefined;
    await upsertCustomer(crm, sale.total, sale.loyaltyRedeemPoints || 0);
  });

  // Fire-and-forget after the local commit, exactly like the legacy app.
  pushSale(saleId);
  pushStock(touchedStock);
  return saleId;
}

/** Returns remaining unrefunded recipe- and modifier-linked stock for voided or re-opened items. */
export async function restoreInventory(
  items: CartItem[],
  preloadedMenuById?: Map<string, MenuItem>,
): Promise<void> {
  const menuById = preloadedMenuById ?? (await safeLoadMenuMap());
  const recipes = await fetchRecipesForLines(items, menuById, (id) =>
    db.recipes.where('menuItemId').equals(id).toArray(),
  );
  const restoredByInventory = collectLineIngredientRequirements(items, recipes, menuById, true);
  for (const [inventoryId, restoredQty] of restoredByInventory) {
    const ingredient = await db.inventory.get(inventoryId);
    if (!ingredient) continue;
    const nextStock = Math.round(((Number(ingredient.stock) || 0) + restoredQty) * 1000) / 1000;
    await db.inventory.update(inventoryId, { stock: nextStock });
  }
  for (const [inventoryId, modQty] of collectModifierIngredientUsage(items, true)) {
    const ingredient = await db.inventory.get(inventoryId);
    if (!ingredient) continue;
    await db.inventory.update(inventoryId, {
      stock: (Number(ingredient.stock) || 0) + modQty,
    });
  }
}

/** Pulls a completed sale back into the counter cart: restocks remaining qty, reverses CRM, deletes it, audits it. */
export async function reopenSale(sale: Sale, user: string) {
  const menuById = await safeLoadMenuMap();
  await db.transaction('rw', [db.sales, db.inventory, db.recipes, db.menu, db.deliveries, db.customers], async () => {
    await restoreInventory(sale.items, menuById);
    await reverseCustomerSale(sale);
    await db.sales.delete(sale.id!);
    await db.deliveries.where('saleId').equals(sale.id!).delete();
  });
  if (sale.cloudId) deleteSale(sale.cloudId);
  await logAudit('SALE_EDIT', `Order #${sale.id} re-opened into cart for editing`, user, sale.id);
}
