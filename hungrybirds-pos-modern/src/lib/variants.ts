import type { MenuItem, ModifierGroup } from './db/types';

export const VARIANT_PRESETS: ReadonlyArray<{ label: string; options: readonly string[] }> = [
  { label: '4 Sizes (S / M / L / XL)', options: ['Small', 'Medium', 'Large', 'XL'] },
  { label: '3 Sizes (S / M / L)', options: ['Small', 'Medium', 'Large'] },
  { label: 'Portions (Half / Full)', options: ['Half', 'Full'] },
];

export interface MenuVariantGroup {
  kind: 'group';
  groupId: string;
  name: string;
  categoryId: string;
  imageUrl: string;
  variants: MenuItem[];
  minPrice: number;
  maxPrice: number;
}

export type MenuCardEntry = { kind: 'single'; item: MenuItem } | MenuVariantGroup;

export function newVariantGroupId(): string {
  return `VGRP_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

/** Joins card name and option label with a dash so trailing `(Modifier)` formatting never collides. */
export function formatVariantDishName(groupName: string, variantLabel: string): string {
  return `${groupName.trim()} - ${variantLabel.trim()}`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Strips the shared `groupName` (plus common separators like `-`, `–`, `:`, or parentheses)
 * from an existing item name so pre-existing dishes suggest clean size labels when bound.
 */
export function inferVariantLabel(itemName: string, groupName: string): string {
  const rawName = String(itemName || '').trim();
  const rawGroup = String(groupName || '').trim();
  if (!rawName || !rawGroup) return rawName;

  const escapedGroup = escapeRegExp(rawGroup);
  let stripped = rawName;
  const leading = new RegExp(`^${escapedGroup}\\s*(?:[-–:|(]+\\s*)?`, 'i');
  const trailing = new RegExp(`(?:\\s*[-–:|)]+)?\\s*${escapedGroup}$`, 'i');

  if (leading.test(stripped)) {
    stripped = stripped.replace(leading, '');
  } else if (trailing.test(stripped)) {
    stripped = stripped.replace(trailing, '');
  } else {
    stripped = stripped.replace(new RegExp(escapedGroup, 'i'), '');
  }

  stripped = stripped
    .trim()
    .replace(/^[-–:|(\s]+/, '')
    .replace(/[-–:|)\s]+$/, '')
    .trim();

  return stripped || rawName;
}

/** Computes the longest shared leading word prefix across 2+ dish names for bind pre-filling. */
export function inferCommonGroupName(names: readonly string[]): string {
  const cleaned = names.map((n) => String(n || '').trim()).filter(Boolean);
  if (cleaned.length < 2) return '';

  const wordLists = cleaned.map((name) => name.split(/\s+/));
  const minLen = Math.min(...wordLists.map((words) => words.length));
  const common: string[] = [];

  for (let i = 0; i < minLen; i += 1) {
    const candidate = wordLists[0][i];
    const lower = candidate.toLowerCase();
    if (wordLists.every((words) => words[i].toLowerCase() === lower)) {
      common.push(candidate);
    } else {
      break;
    }
  }

  return common
    .join(' ')
    .replace(/[-–:|(\s]+$/, '')
    .trim();
}

export function sortVariants(items: readonly MenuItem[]): MenuItem[] {
  return [...items].sort((a, b) => {
    const aHasOrder = typeof a.variantOrder === 'number' && Number.isFinite(a.variantOrder);
    const bHasOrder = typeof b.variantOrder === 'number' && Number.isFinite(b.variantOrder);
    if (aHasOrder && bHasOrder && a.variantOrder !== b.variantOrder) {
      return (a.variantOrder as number) - (b.variantOrder as number);
    }
    if (aHasOrder !== bHasOrder) return aHasOrder ? -1 : 1;

    const priceDiff = (Number(a.price) || 0) - (Number(b.price) || 0);
    if (priceDiff !== 0) return priceDiff;

    return (a.name || '').localeCompare(b.name || '');
  });
}

/**
 * Collapses bound `variantGroupId` dishes (with 2+ members) into single POS cards while
 * downgrading 1-member groups cleanly back into standalone cards.
 */
export function buildMenuCards(items: readonly MenuItem[], query = ''): MenuCardEntry[] {
  const byGroup = new Map<string, MenuItem[]>();
  for (const item of items) {
    const gid = item.variantGroupId?.trim();
    if (!gid) continue;
    const bucket = byGroup.get(gid) ?? [];
    bucket.push(item);
    byGroup.set(gid, bucket);
  }

  const emittedGroups = new Set<string>();
  const rawCards: MenuCardEntry[] = [];

  for (const item of items) {
    const gid = item.variantGroupId?.trim();
    const members = gid ? byGroup.get(gid) : undefined;
    if (!gid || !members || members.length < 2) {
      rawCards.push({ kind: 'single', item });
      continue;
    }
    if (emittedGroups.has(gid)) continue;
    emittedGroups.add(gid);

    const variants = sortVariants(members);
    const prices = variants.map((v) => Number(v.price) || 0);
    const name = variants.find((v) => v.variantGroupName?.trim())?.variantGroupName?.trim() || variants[0].name;
    const categoryId = variants[0].categoryId || '';
    const imageUrl = variants.find((v) => v.imageUrl?.trim())?.imageUrl?.trim() || '';

    rawCards.push({
      kind: 'group',
      groupId: gid,
      name,
      categoryId,
      imageUrl,
      variants,
      minPrice: Math.min(...prices),
      maxPrice: Math.max(...prices),
    });
  }

  const q = query.trim().toLowerCase();
  if (!q) return rawCards;

  return rawCards.filter((entry) => {
    if (entry.kind === 'single') {
      if ((entry.item.name || '').toLowerCase().includes(q)) return true;
      return Boolean(entry.item.dealItems?.some((comp) => (comp.name || '').toLowerCase().includes(q)));
    }
    if (entry.name.toLowerCase().includes(q)) return true;
    return entry.variants.some(
      (v) =>
        (v.name || '').toLowerCase().includes(q) ||
        (v.variantLabel || '').toLowerCase().includes(q),
    );
  });
}

export function groupCartQty(
  variants: readonly MenuItem[],
  cartQtyByMenuId: Record<string, number>,
): number {
  let total = 0;
  for (const variant of variants) {
    total += cartQtyByMenuId[variant.id] || 0;
  }
  return total;
}

export function formatVariantPriceRange(
  minPrice: number,
  maxPrice: number,
  format: (amount: number) => string,
): string {
  if (minPrice === maxPrice) return format(minPrice);
  return `${format(minPrice)} – ${format(maxPrice)}`;
}

export function getDistinctVariantImages(variants: readonly MenuItem[], limit = 4): string[] {
  const cap = Math.max(0, Math.floor(limit));
  if (cap === 0) return [];
  const seen = new Set<string>();
  const images: string[] = [];
  for (const variant of variants) {
    const img = variant.imageUrl?.trim();
    if (!img || seen.has(img)) continue;
    seen.add(img);
    images.push(img);
    if (images.length >= cap) break;
  }
  return images;
}

export function createDefaultVariantRows(
  preset: readonly string[] = VARIANT_PRESETS[0].options,
): Array<{
  label: string;
  price: string;
  imageUrl?: string;
  recipes: Array<{ inventoryId: string; qtyRequired: string | number }>;
  useCustomModifiers: boolean;
  modifierGroups: ModifierGroup[];
}> {
  return preset.map((label) => ({
    label,
    price: '',
    recipes: [],
    useCustomModifiers: false,
    modifierGroups: [],
  }));
}
