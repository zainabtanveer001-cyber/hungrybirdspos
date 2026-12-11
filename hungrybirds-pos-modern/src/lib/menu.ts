import { db } from './db';
import { logAudit } from './audit';
import { isActiveSale } from './orderSearch';
import { pushCategory, pushMenu } from './sync';
import { componentMultiplier, formatDealSummary } from './deals';
import { sanitizeModifierGroups } from './modifiers';
import { formatVariantDishName, newVariantGroupId } from './variants';
import { normalizeWebsiteCategoryOverride } from './websiteCatalog';
import type { Category, CategoryChannel, DealComponent, MenuItem, ModifierGroup, Recipe } from './db/types';

export const MAX_IMAGE_DIMENSION = 800;
export const IMAGE_JPEG_QUALITY = 0.72;
export const MAX_COMPRESSED_IMAGE_BYTES = 650 * 1024;

/** Scales image dimensions to fit within `maxDimension` while preserving aspect ratio. */
export function scaleImageDimensions(
  width: number,
  height: number,
  maxDimension = MAX_IMAGE_DIMENSION,
): { width: number; height: number } {
  const w = Math.max(1, Math.round(Number(width) || 1));
  const h = Math.max(1, Math.round(Number(height) || 1));
  if (w <= maxDimension && h <= maxDimension) return { width: w, height: h };
  const scale = maxDimension / Math.max(w, h);
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
  };
}

/**
 * Reads a local image file, downscales it on an offscreen canvas, and encodes
 * a compressed JPEG data URL that stays under Firestore's per-field size cap.
 */
export function compressImageFile(
  file: File,
  maxDimension = MAX_IMAGE_DIMENSION,
  initialQuality = IMAGE_JPEG_QUALITY,
): Promise<string> {
  if (!file || !file.type.startsWith('image/')) {
    return Promise.reject(new Error('Please choose a valid image file.'));
  }

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error || new Error('Failed to read image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Failed to decode image file.'));
      img.onload = () => {
        const { width, height } = scaleImageDimensions(img.width, img.height, maxDimension);
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas context unavailable for image compression.'));
          return;
        }
        // Fill white background so transparent PNGs do not render black in JPEG.
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);

        const qualities = [initialQuality, 0.55, 0.4];
        let dataUrl = canvas.toDataURL('image/jpeg', initialQuality);
        for (const q of qualities) {
          dataUrl = canvas.toDataURL('image/jpeg', q);
          if (dataUrl.length <= MAX_COMPRESSED_IMAGE_BYTES) break;
        }
        resolve(dataUrl);
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

let categorySeq = 0;

export function newCategoryId(): string {
  categorySeq = (categorySeq + 1) % 1000;
  return `CAT_${Date.now()}_${categorySeq}`;
}

export function newMenuItemId(): string {
  return `MENU_${Date.now()}`;
}

export function newVariantMenuItemId(index: number): string {
  return `MENU_${Date.now()}_${index}_${Math.random().toString(36).slice(2, 5)}`;
}

export async function saveCategory(
  name: string,
  user: string,
  channel: CategoryChannel = 'BOTH',
): Promise<Category> {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('Enter a category name.');
  const cleanChannel: CategoryChannel =
    channel === 'POS_ONLY' || channel === 'WEBSITE_ONLY' ? channel : 'BOTH';
  const category: Category = {
    id: newCategoryId(),
    name: trimmed,
    ...(cleanChannel !== 'BOTH' ? { channel: cleanChannel } : {}),
  };
  await db.categories.put(category);
  await pushCategory(category.id);
  await logAudit(
    'CATEGORY_ADDED',
    `Category "${trimmed}" added${cleanChannel !== 'BOTH' ? ` (${cleanChannel})` : ''}`,
    user,
  );
  return category;
}

/** Updates whether an existing category appears on POS, customer website, or both. */
export async function updateCategoryChannel(
  id: string,
  channel: CategoryChannel,
  user: string,
): Promise<Category | undefined> {
  const existing = await db.categories.get(id);
  if (!existing) return undefined;
  const cleanChannel: CategoryChannel =
    channel === 'POS_ONLY' || channel === 'WEBSITE_ONLY' ? channel : 'BOTH';
  const updated: Category = {
    ...existing,
    channel: cleanChannel === 'BOTH' ? undefined : cleanChannel,
  };
  await db.categories.put(updated);
  await pushCategory(id);
  await logAudit('CATEGORY_UPDATED', `Category "${existing.name}" channel set to ${cleanChannel}`, user);
  return updated;
}

/** Items fall back to "Uncategorized" (and clear stale websiteCategoryId) rather than being deleted with their category. */
export async function deleteCategory(id: string, user: string): Promise<number> {
  const category = await db.categories.get(id);
  if (!category) return 0;
  const affected = await db.menu.where('categoryId').equals(id).count();
  await db.categories.delete(id);
  await pushCategory(id);
  if (typeof db.menu?.toArray === 'function') {
    const allItems = await db.menu.toArray();
    const clearedIds: string[] = [];
    for (const item of allItems) {
      if (item.websiteCategoryId === id) {
        await db.menu.put({ ...item, websiteCategoryId: undefined });
        clearedIds.push(item.id);
      }
    }
    if (clearedIds.length) {
      await Promise.all(clearedIds.map((itemId) => pushMenu(itemId)));
    }
  }
  await logAudit('CATEGORY_DELETED', `Category "${category.name}" deleted (${affected} items moved to Uncategorized)`, user);
  return affected;
}

export async function usedInSales(menuItemId: string): Promise<number> {
  const sales = await db.sales.toArray();
  return sales.filter((sale) => isActiveSale(sale) && (sale.items || []).some((line) => line.menuItemId === menuItemId)).length;
}

export interface MenuItemDraft {
  name: string;
  price: string | number;
  categoryId: string;
  imageUrl?: string;
  description?: string;
  available?: boolean;
  showOnWebsite?: boolean;
  websiteCategoryId?: string;
  soldByWeight?: boolean;
  modifierGroups?: ModifierGroup[];
}

export interface RecipeDraft {
  inventoryId: string;
  qtyRequired: string | number;
}

export interface VariantDraftRow {
  id?: string;
  label: string;
  customName?: string;
  price: string | number;
  imageUrl?: string;
  recipes: RecipeDraft[];
  useCustomModifiers?: boolean;
  modifierGroups?: ModifierGroup[];
  showOnWebsite?: boolean;
}

/**
 * Resolves a variant item's own `imageUrl` without clobbering distinct sibling photos.
 * Priority: explicit `rowImageUrl` (including `""` removal) -> existing item's `imageUrl` -> optional group fallback.
 */
export function resolveVariantImageUrl(
  rowImageUrl: string | undefined,
  existingImageUrl: string | undefined,
  fallbackGroupImageUrl: string | undefined,
): string {
  if (rowImageUrl !== undefined) return rowImageUrl.trim();
  if (existingImageUrl?.trim()) return existingImageUrl.trim();
  return fallbackGroupImageUrl?.trim() || '';
}

export interface VariantGroupInput {
  groupId?: string;
  groupName: string;
  categoryId: string;
  imageUrl?: string;
  sharedModifierGroups?: ModifierGroup[];
  showOnWebsite?: boolean;
  websiteCategoryId?: string;
  variants: VariantDraftRow[];
}

export interface DealComponentInput {
  menuItemId: string;
  qty: number;
  weightKg?: number;
}

export interface DealDraft {
  name: string;
  price: string | number;
  categoryId: string;
  imageUrl?: string;
  description?: string;
  available?: boolean;
  showOnWebsite?: boolean;
  websiteCategoryId?: string;
  components: DealComponentInput[];
}

function cleanRecipeRows(recipeRows: RecipeDraft[]): Array<{ inventoryId: string; qtyRequired: number }> {
  return (recipeRows || [])
    .map((row) => ({ inventoryId: row.inventoryId, qtyRequired: parseFloat(String(row.qtyRequired)) }))
    .filter((row) => row.inventoryId && Number.isFinite(row.qtyRequired) && row.qtyRequired > 0);
}

function clearVariantFields(item: MenuItem): MenuItem {
  return {
    ...item,
    variantGroupId: undefined,
    variantGroupName: undefined,
    variantLabel: undefined,
    variantOrder: undefined,
    useCustomModifiers: undefined,
  };
}

/** Clears dangling variant metadata if removing/deleting left a group with just 1 item. */
async function dissolveSingletonVariantGroups(groupIds: Iterable<string>): Promise<string[]> {
  const uniqueGroups = [...new Set([...groupIds].filter(Boolean))];
  if (!uniqueGroups.length) return [];
  const all = await db.menu.toArray();
  const clearedIds: string[] = [];
  for (const gid of uniqueGroups) {
    const members = all.filter((m) => m.variantGroupId === gid);
    if (members.length === 1) {
      await db.menu.put(clearVariantFields(members[0]));
      clearedIds.push(members[0].id);
    }
  }
  return clearedIds;
}

/** Writes the item and replaces its recipe rows in one transaction. */
export async function saveMenuItem(
  draft: MenuItemDraft,
  recipeRows: RecipeDraft[],
  user: string,
  existingId?: string,
): Promise<string> {
  const name = draft.name.trim();
  const price = parseFloat(String(draft.price));
  if (!name) throw new Error('Enter a dish name.');
  if (!Number.isFinite(price) || price <= 0) throw new Error('Price must be a positive number.');
  if (!draft.categoryId) throw new Error('Choose a category.');

  const id = existingId || newMenuItemId();
  const cleanRecipes = cleanRecipeRows(recipeRows);

  await db.transaction('rw', db.menu, db.recipes, async () => {
    const existing = existingId ? await db.menu.get(existingId) : undefined;
    const cleanedGroups =
      draft.modifierGroups !== undefined ? sanitizeModifierGroups(draft.modifierGroups) : undefined;
    const merged: MenuItem = {
      ...(existing ?? {}),
      id,
      name,
      price,
      categoryId: draft.categoryId,
      imageUrl: draft.imageUrl !== undefined ? draft.imageUrl.trim() : (existing?.imageUrl || ''),
      modifierGroups:
        cleanedGroups !== undefined
          ? cleanedGroups.length > 0
            ? cleanedGroups
            : undefined
          : existing?.modifierGroups,
    };
    if (draft.description !== undefined) merged.description = draft.description.trim();
    merged.available = draft.available ?? existing?.available ?? true;
    const nextShow = draft.showOnWebsite !== undefined ? draft.showOnWebsite : existing?.showOnWebsite;
    merged.showOnWebsite = nextShow !== false;
    merged.websiteCategoryId =
      draft.websiteCategoryId !== undefined
        ? normalizeWebsiteCategoryOverride(draft.websiteCategoryId, draft.categoryId)
        : normalizeWebsiteCategoryOverride(existing?.websiteCategoryId, draft.categoryId);
    merged.soldByWeight = draft.soldByWeight ? true : undefined;

    await db.menu.put(merged);
    await db.recipes.where('menuItemId').equals(id).delete();
    if (cleanRecipes.length) {
      await db.recipes.bulkAdd(cleanRecipes.map((row) => ({ ...row, menuItemId: id })) as Recipe[]);
    }
  });

  await pushMenu(id);
  await logAudit(
    existingId ? 'MENU_ITEM_UPDATED' : 'MENU_ITEM_ADDED',
    `${existingId ? 'Updated' : 'Added'} "${name}" at ${price}${draft.soldByWeight ? '/kg' : ''} with ${cleanRecipes.length} recipe line(s)`,
    user,
  );
  return id;
}

/** Saves or updates a custom fixed Deal / Combo with component dishes and snapshot fallback recipes. */
export async function saveDealItem(
  draft: DealDraft,
  user: string,
  existingId?: string,
): Promise<string> {
  const name = draft.name.trim();
  const price = parseFloat(String(draft.price));
  if (!name) throw new Error('Enter a deal name.');
  if (!Number.isFinite(price) || price <= 0) throw new Error('Deal price must be a positive number.');
  if (!draft.categoryId) throw new Error('Choose a category for this deal.');
  if (!draft.components || draft.components.length === 0) {
    throw new Error('Select at least 1 menu item to include in this deal.');
  }

  // Merge duplicate (menuItemId, weightKg) selections while keeping order.
  const mergedComponents = new Map<string, DealComponentInput>();
  for (const raw of draft.components) {
    const menuItemId = String(raw.menuItemId || '').trim();
    const qty = Math.max(0, Number(raw.qty) || 0);
    const weightKg = raw.weightKg !== undefined ? Math.round(Math.max(0, Number(raw.weightKg) || 0) * 1000) / 1000 : undefined;
    if (!menuItemId || qty <= 0) continue;
    const key = weightKg ? `${menuItemId}::wt:${weightKg}` : menuItemId;
    const prev = mergedComponents.get(key);
    if (prev) prev.qty += qty;
    else mergedComponents.set(key, { menuItemId, qty, ...(weightKg ? { weightKg } : {}) });
  }
  const cleanInputs = [...mergedComponents.values()];
  if (cleanInputs.length === 0) {
    throw new Error('Add at least 1 menu item with a positive quantity.');
  }

  const id = existingId || newMenuItemId();
  let summary = '';
  let regularPrice = 0;

  await db.transaction('rw', db.menu, db.recipes, async () => {
    const existing = existingId ? await db.menu.get(existingId) : undefined;
    const dealItems: DealComponent[] = [];
    let rawRegular = 0;

    for (const comp of cleanInputs) {
      const compMenu = await db.menu.get(comp.menuItemId);
      if (!compMenu) {
        throw new Error('One or more selected deal items no longer exist on the menu.');
      }
      if (compMenu.isDeal) {
        throw new Error(`"${compMenu.name}" is already a deal — deals cannot include other deals.`);
      }
      if (compMenu.soldByWeight && (!comp.weightKg || comp.weightKg <= 0)) {
        throw new Error(`Enter a weight in kg for "${compMenu.name}".`);
      }

      const compRecipes = await db.recipes.where('menuItemId').equals(compMenu.id).toArray();
      const fallbackRecipes = compRecipes
        .map((r) => ({ inventoryId: r.inventoryId, qtyRequired: Number(r.qtyRequired) || 0 }))
        .filter((r) => r.inventoryId && r.qtyRequired > 0);

      const cleanComp: DealComponent = {
        menuItemId: compMenu.id,
        name: compMenu.name,
        qty: Math.round(comp.qty * 1000) / 1000,
        ...(compMenu.soldByWeight && comp.weightKg ? { weightKg: comp.weightKg } : {}),
        ...(fallbackRecipes.length > 0 ? { fallbackRecipes } : {}),
      };
      rawRegular += (Number(compMenu.price) || 0) * componentMultiplier(cleanComp);
      dealItems.push(cleanComp);
    }

    regularPrice = Math.round(rawRegular * 100) / 100;
    summary = formatDealSummary(dealItems);
    const customDesc = draft.description?.trim();
    const nextDealShow = draft.showOnWebsite !== undefined ? draft.showOnWebsite : existing?.showOnWebsite;
    const baseRecord: MenuItem = {
      ...(existing ?? {}),
      id,
      name,
      price,
      categoryId: draft.categoryId,
      imageUrl: draft.imageUrl !== undefined ? draft.imageUrl.trim() : (existing?.imageUrl || ''),
      description: customDesc || `Includes: ${summary}`,
      available: draft.available ?? existing?.available ?? true,
      showOnWebsite: nextDealShow !== false,
      websiteCategoryId:
        draft.websiteCategoryId !== undefined
          ? normalizeWebsiteCategoryOverride(draft.websiteCategoryId, draft.categoryId)
          : normalizeWebsiteCategoryOverride(existing?.websiteCategoryId, draft.categoryId),
      soldByWeight: undefined,
      isDeal: true,
      dealItems,
      regularPrice,
    };
    const merged = clearVariantFields(baseRecord);

    await db.menu.put(merged);
    await db.recipes.where('menuItemId').equals(id).delete();
  });

  await pushMenu(id);
  await logAudit(
    existingId ? 'DEAL_UPDATED' : 'DEAL_ADDED',
    `${existingId ? 'Updated' : 'Created'} deal "${name}" at ${price} (regular ${regularPrice}): ${summary}`,
    user,
  );
  return id;
}

/**
 * Atomically saves a multi-variant card (2+ `MenuItem` records sharing `variantGroupId`),
 * replacing each variant's separate recipe rows and safely unbinding any removed members.
 */
export async function saveVariantGroup(
  input: VariantGroupInput,
  user: string,
): Promise<{ groupId: string; itemIds: string[] }> {
  const groupName = input.groupName.trim();
  if (!groupName) throw new Error('Enter a dish / card name.');
  if (!input.categoryId) throw new Error('Choose a category.');
  if (!input.variants || input.variants.length < 2) {
    throw new Error('Add at least 2 variants (e.g. Small and Large).');
  }

  const seenLabels = new Set<string>();
  const validated = input.variants.map((row, index) => {
    const label = String(row.label || '').trim();
    if (!label) throw new Error(`Variant #${index + 1} needs a size or option label.`);
    const key = label.toLowerCase();
    if (seenLabels.has(key)) {
      throw new Error(`Duplicate variant label "${label}". Each option must be unique.`);
    }
    seenLabels.add(key);

    const price = parseFloat(String(row.price));
    if (!Number.isFinite(price) || price <= 0) {
      throw new Error(`Price for "${label}" must be a positive number.`);
    }
    return {
      ...row,
      label,
      price,
      cleanRecipes: cleanRecipeRows(row.recipes),
    };
  });

  const isEdit = Boolean(input.groupId?.trim());
  const groupId = input.groupId?.trim() || newVariantGroupId();
  const cleanedSharedModifiers = sanitizeModifierGroups(input.sharedModifierGroups ?? []);
  const itemIds: string[] = [];
  const pushedSet = new Set<string>();

  await db.transaction('rw', db.menu, db.recipes, async () => {
    if (isEdit) {
      const submittedIds = new Set(validated.map((v) => v.id).filter((id): id is string => Boolean(id)));
      const existingAll = await db.menu.toArray();
      for (const orphan of existingAll) {
        if (orphan.variantGroupId === groupId && !submittedIds.has(orphan.id)) {
          await db.menu.put(clearVariantFields(orphan));
          pushedSet.add(orphan.id);
        }
      }
    }

    for (let index = 0; index < validated.length; index += 1) {
      const row = validated[index];
      const id = row.id?.trim() || newVariantMenuItemId(index);
      const existing = row.id ? await db.menu.get(row.id) : undefined;
      const name = row.customName?.trim() || formatVariantDishName(groupName, row.label);
      const useCustom = Boolean(row.useCustomModifiers);
      const nextModifiers = useCustom
        ? sanitizeModifierGroups(row.modifierGroups ?? [])
        : cleanedSharedModifiers;

      const rowShow =
        input.showOnWebsite === false
          ? false
          : row.showOnWebsite !== undefined
            ? row.showOnWebsite !== false
            : existing?.showOnWebsite !== false;
      const nextWebCat =
        input.websiteCategoryId !== undefined
          ? normalizeWebsiteCategoryOverride(input.websiteCategoryId, input.categoryId)
          : normalizeWebsiteCategoryOverride(existing?.websiteCategoryId, input.categoryId);

      const merged: MenuItem = {
        ...(existing ?? {}),
        id,
        name,
        price: row.price,
        categoryId: input.categoryId,
        imageUrl: resolveVariantImageUrl(row.imageUrl, existing?.imageUrl, input.imageUrl),
        modifierGroups: nextModifiers.length > 0 ? nextModifiers : undefined,
        available: existing?.available ?? true,
        showOnWebsite: rowShow,
        websiteCategoryId: nextWebCat,
        soldByWeight: undefined,
        variantGroupId: groupId,
        variantGroupName: groupName,
        variantLabel: row.label,
        variantOrder: index,
        useCustomModifiers: useCustom ? true : undefined,
      };

      await db.menu.put(merged);
      await db.recipes.where('menuItemId').equals(id).delete();
      if (row.cleanRecipes.length) {
        await db.recipes.bulkAdd(row.cleanRecipes.map((r) => ({ ...r, menuItemId: id })) as Recipe[]);
      }
      itemIds.push(id);
      pushedSet.add(id);
    }
  });

  await Promise.all([...pushedSet].map((id) => pushMenu(id)));
  await logAudit(
    isEdit ? 'VARIANT_GROUP_UPDATED' : 'VARIANT_GROUP_ADDED',
    `${isEdit ? 'Updated' : 'Created'} variant card "${groupName}" with ${validated.length} options (${validated.map((v) => v.label).join(', ')})`,
    user,
  );
  return { groupId, itemIds };
}

/** Binds 2+ pre-existing menu items into one POS card while preserving their names, prices, and recipes. */
export async function bindExistingMenuItems(
  input: {
    groupName: string;
    categoryId: string;
    imageUrl?: string;
    items: Array<{ id: string; label: string }>;
  },
  user: string,
): Promise<string> {
  const groupName = input.groupName.trim();
  if (!groupName) throw new Error('Enter a name for the combined card.');
  if (!input.categoryId) throw new Error('Choose a category.');
  if (!input.items || input.items.length < 2) {
    throw new Error('Select at least 2 existing items to bind into one card.');
  }

  const seenIds = new Set<string>();
  const seenLabels = new Set<string>();
  const entries = input.items.map((entry, idx) => {
    const id = String(entry.id || '').trim();
    const label = String(entry.label || '').trim();
    if (!id || seenIds.has(id)) throw new Error('Duplicate or missing menu item selection.');
    seenIds.add(id);
    if (!label) throw new Error(`Item #${idx + 1} needs a size or option label.`);
    const labelKey = label.toLowerCase();
    if (seenLabels.has(labelKey)) {
      throw new Error(`Duplicate variant label "${label}". Each option must be unique.`);
    }
    seenLabels.add(labelKey);
    return { id, label };
  });

  const groupId = newVariantGroupId();
  const touchedIds: string[] = [];

  await db.transaction('rw', db.menu, async () => {
    const loaded: MenuItem[] = [];
    for (const entry of entries) {
      const existing = await db.menu.get(entry.id);
      if (!existing) throw new Error('One or more selected menu items no longer exist.');
      if (existing.isDeal) {
        throw new Error(`"${existing.name}" is a custom deal and cannot be bound into a variant card.`);
      }
      if (existing.soldByWeight) {
        throw new Error(`"${existing.name}" is sold by weight and cannot be bound into a variant card.`);
      }
      loaded.push(existing);
    }

    const previousGroups = loaded
      .map((m) => m.variantGroupId)
      .filter((gid): gid is string => Boolean(gid));
    const modSignatures = new Set(loaded.map((m) => JSON.stringify(m.modifierGroups ?? [])));
    const hasPerVariantCustomModifiers = modSignatures.size > 1;
    const sharedPhoto = input.imageUrl?.trim();

    for (let index = 0; index < loaded.length; index += 1) {
      const item = loaded[index];
      const label = entries[index].label;
      await db.menu.put({
        ...item,
        categoryId: input.categoryId,
        imageUrl: item.imageUrl?.trim() || sharedPhoto || '',
        variantGroupId: groupId,
        variantGroupName: groupName,
        variantLabel: label,
        variantOrder: index,
        useCustomModifiers:
          hasPerVariantCustomModifiers && (item.modifierGroups?.length ?? 0) > 0 ? true : undefined,
      });
      touchedIds.push(item.id);
    }

    const dissolved = await dissolveSingletonVariantGroups(previousGroups);
    for (const cid of dissolved) {
      if (!touchedIds.includes(cid)) touchedIds.push(cid);
    }
  });

  await Promise.all(touchedIds.map((id) => pushMenu(id)));
  await logAudit(
    'VARIANT_GROUP_BOUND',
    `Bound ${entries.length} existing items into card "${groupName}" (${entries.map((e) => e.label).join(', ')})`,
    user,
  );
  return groupId;
}

/** Unbinds a single menu item from its variant card, auto-clearing a lone remaining sibling. */
export async function unbindVariantItem(itemId: string, user: string): Promise<void> {
  const pushedIds: string[] = [];
  let itemName = itemId;

  await db.transaction('rw', db.menu, async () => {
    const target = await db.menu.get(itemId);
    if (!target || !target.variantGroupId) return;
    itemName = target.name;
    const prevGroupId = target.variantGroupId;
    await db.menu.put(clearVariantFields(target));
    pushedIds.push(target.id);

    const dissolved = await dissolveSingletonVariantGroups([prevGroupId]);
    pushedIds.push(...dissolved);
  });

  if (!pushedIds.length) return;
  await Promise.all(pushedIds.map((id) => pushMenu(id)));
  await logAudit('VARIANT_UNBOUND', `Unbound "${itemName}" from its variant card`, user);
}

/** Unbinds every item in a variant card back into standalone menu items. */
export async function unbindVariantGroup(groupId: string, user: string): Promise<number> {
  const pushedIds: string[] = [];
  let groupName = groupId;

  await db.transaction('rw', db.menu, async () => {
    const all = await db.menu.toArray();
    const members = all.filter((m) => m.variantGroupId === groupId);
    if (!members.length) return;
    groupName = members.find((m) => m.variantGroupName)?.variantGroupName || members[0].name;
    for (const member of members) {
      await db.menu.put(clearVariantFields(member));
      pushedIds.push(member.id);
    }
  });

  if (!pushedIds.length) return 0;
  await Promise.all(pushedIds.map((id) => pushMenu(id)));
  await logAudit(
    'VARIANT_GROUP_UNBOUND',
    `Unbound ${pushedIds.length} items from variant card "${groupName}"`,
    user,
  );
  return pushedIds.length;
}

/** Quickly toggles Website visibility (`showOnWebsite`) for one dish or a variant group and pushes to Firestore. */
export async function setMenuItemWebsiteVisibility(
  itemIds: readonly string[],
  showOnWebsite: boolean,
  user: string,
): Promise<number> {
  const uniqueIds = [...new Set(itemIds.map((id) => String(id || '').trim()).filter(Boolean))];
  if (!uniqueIds.length) return 0;

  const touchedIds: string[] = [];
  const labels: string[] = [];
  await db.transaction('rw', db.menu, async () => {
    for (const id of uniqueIds) {
      const existing = await db.menu.get(id);
      if (!existing) continue;
      await db.menu.put({ ...existing, showOnWebsite });
      touchedIds.push(id);
      labels.push(existing.variantGroupName || existing.name);
    }
  });

  if (!touchedIds.length) return 0;
  await Promise.all(touchedIds.map((id) => pushMenu(id)));
  const summary = [...new Set(labels)].slice(0, 3).join(', ');
  await logAudit(
    'MENU_WEBSITE_VISIBILITY_UPDATED',
    `${showOnWebsite ? 'Shown on Website' : 'Hidden from Website'}: ${summary} (${touchedIds.length} item${touchedIds.length === 1 ? '' : 's'})`,
    user,
  );
  return touchedIds.length;
}

export async function deleteMenuItem(id: string, user: string, force = false): Promise<void> {
  const item = await db.menu.get(id);
  if (!item) return;
  if (!force) {
    const sales = await usedInSales(id);
    if (sales > 0) throw new Error(`${item.name} appears in ${sales} sale(s). Deleting it keeps those sales but breaks reporting by item.`);
  }
  const prevGroupId = item.variantGroupId;
  let clearedSiblingIds: string[] = [];
  await db.transaction('rw', db.menu, db.recipes, async () => {
    await db.recipes.where('menuItemId').equals(id).delete();
    await db.menu.delete(id);
    if (prevGroupId) {
      clearedSiblingIds = await dissolveSingletonVariantGroups([prevGroupId]);
    }
  });
  await pushMenu(id);
  if (clearedSiblingIds.length) {
    await Promise.all(clearedSiblingIds.map((sid) => pushMenu(sid)));
  }
  await logAudit('MENU_ITEM_DELETED', `Deleted "${item.name}" and its recipe`, user);
}
