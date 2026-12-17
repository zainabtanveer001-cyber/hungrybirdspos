import { db } from './db';
import { logAudit } from './audit';
import { formatAmount } from './format';
import { reverseCustomerSale, upsertCustomer } from './customers';
import { collectLineIngredientRequirements, fetchRecipesForLines } from './deals';
import { collectModifierIngredientUsage } from './modifiers';
import { getSaleOrderNumber } from './orderSearch';
import { pushSale, pushStock } from './sync';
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
  const [menuList, categoryList, shiftStartRow] = await Promise.all([
    Promise.resolve().then(() => db.menu.toArray()).catch(() => []),
    Promise.resolve().then(() => db.categories.toArray()).catch(() => []),
    Promise.resolve().then(() => db.settings?.get?.('shiftStartTime')).catch(() => undefined),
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
  const nowMs = Date.now();
  const shiftStartMs = shiftStartRow?.value ? Date.parse(String(shiftStartRow.value)) : Number.NaN;
  const saleTimestamp =
    Number.isFinite(shiftStartMs) && shiftStartMs > nowMs && shiftStartMs - nowMs <= 24 * 60 * 60 * 1000
      ? new Date(shiftStartMs + 1000).toISOString()
      : new Date(nowMs).toISOString();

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
      timestamp: saleTimestamp,
    };
    saleId = (await db.sales.add(sale)) as number;
    if (typeof db.sales.update === 'function') {
      await db.sales.update(saleId, { localId: saleId, orderNumber: `HBR-${saleId}` });
    }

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

/**
 * Soft-voids completed orders without deleting sales or customer profiles so every bill
 * stays permanently stored and searchable by order # or phone while stock & CRM reverse.
 */
export async function voidSales(ids: number[], user: string, returnStock = true): Promise<Sale[]> {
  const menuById = await safeLoadMenuMap();
  const voided: Sale[] = [];
  const now = new Date().toISOString();

  await db.transaction('rw', [db.sales, db.inventory, db.recipes, db.menu, db.deliveries, db.customers], async () => {
    for (const id of ids) {
      const sale = await db.sales.get(id);
      if (!sale || sale.voided) continue;
      if (returnStock) await restoreInventory(sale.items, menuById);
      await reverseCustomerSale(sale);
      const patch: Partial<Sale> = {
        voided: true,
        voidedAt: now,
        voidedBy: user,
        voidReason: 'VOIDED',
        updatedAt: now,
      };
      if (sale.orderType === 'DELIVERY') patch.deliveryStatus = 'CANCELLED';
      if (typeof db.sales.update === 'function') {
        await db.sales.update(id, patch);
      }
      await db.deliveries.where('saleId').equals(id).delete();
      voided.push({ ...sale, ...patch });
    }
  });

  for (const sale of voided) {
    if (sale.id != null) pushSale(sale.id);
    await logAudit(
      'SALE_DELETE',
      `Order #${getSaleOrderNumber(sale) || sale.id} voided and archived (${formatAmount(sale.total)})`,
      user,
      sale.id,
    );
  }
  return voided;
}

/**
 * Pulls a completed sale back into the counter cart: restocks remaining qty, reverses CRM,
 * soft-archives the original sale (`REPLACED_BY_EDIT`) instead of deleting it, and audits it.
 */
export async function reopenSale(sale: Sale, user: string) {
  if (sale.voided) return;
  const menuById = await safeLoadMenuMap();
  const now = new Date().toISOString();
  await db.transaction('rw', [db.sales, db.inventory, db.recipes, db.menu, db.deliveries, db.customers], async () => {
    await restoreInventory(sale.items, menuById);
    await reverseCustomerSale(sale);
    const patch: Partial<Sale> = {
      voided: true,
      voidedAt: now,
      voidedBy: user,
      voidReason: 'REPLACED_BY_EDIT',
      updatedAt: now,
    };
    if (sale.orderType === 'DELIVERY') patch.deliveryStatus = 'CANCELLED';
    if (typeof db.sales.update === 'function') {
      await db.sales.update(sale.id!, patch);
    }
    await db.deliveries.where('saleId').equals(sale.id!).delete();
  });
  if (sale.id != null) pushSale(sale.id);
  await logAudit(
    'SALE_EDIT',
    `Order #${getSaleOrderNumber(sale) || sale.id} re-opened into cart for editing (original archived)`,
    user,
    sale.id,
  );
}
