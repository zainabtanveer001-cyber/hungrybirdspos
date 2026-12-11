import type { Category, CategoryChannel, MenuItem } from './db/types';

export const CATEGORY_CHANNELS: ReadonlyArray<{
  value: CategoryChannel;
  label: string;
  shortLabel: string;
}> = [
  { value: 'BOTH', label: 'Both POS & Website', shortLabel: 'Both' },
  { value: 'POS_ONLY', label: 'POS Only (Hidden on Website)', shortLabel: 'POS Only' },
  { value: 'WEBSITE_ONLY', label: 'Website Only (Hidden on POS)', shortLabel: 'Web Only' },
];

/** Normalizes a category's channel, defaulting legacy categories without `channel` to `'BOTH'`. */
export function getCategoryChannel(
  category: Pick<Category, 'channel'> | undefined | null,
): CategoryChannel {
  if (category?.channel === 'POS_ONLY' || category?.channel === 'WEBSITE_ONLY') {
    return category.channel;
  }
  return 'BOTH';
}

/** Returns true when a category should appear on POS counter tabs and POS category pickers. */
export function isPosCategory(category: Pick<Category, 'channel'> | undefined | null): boolean {
  return getCategoryChannel(category) !== 'WEBSITE_ONLY';
}

/** Returns true when a category may contain items shown on the customer website. */
export function isWebsiteCategory(
  category: Pick<Category, 'channel'> | undefined | null,
): boolean {
  return getCategoryChannel(category) !== 'POS_ONLY';
}

/** Cleans an optional website-category override, omitting it when empty or equal to POS `categoryId`. */
export function normalizeWebsiteCategoryOverride(
  websiteCategoryId: string | undefined,
  posCategoryId: string,
): string | undefined {
  const trimmed = typeof websiteCategoryId === 'string' ? websiteCategoryId.trim() : '';
  if (!trimmed || trimmed === posCategoryId) return undefined;
  return trimmed;
}

export interface WebsiteVisibilityStatus {
  visible: boolean;
  effectiveCategoryId: string;
  effectiveCategoryName: string;
  isOverridden: boolean;
  reason?: 'unavailable' | 'item_hidden' | 'pos_only_category';
}

/**
 * Computes whether a dish appears on the customer website and which category tab it belongs to.
 */
export function resolveWebsiteVisibility(
  item: Pick<MenuItem, 'categoryId' | 'websiteCategoryId' | 'showOnWebsite' | 'available'>,
  categoriesById: ReadonlyMap<string, Category>,
): WebsiteVisibilityStatus {
  const overrideId = typeof item.websiteCategoryId === 'string' ? item.websiteCategoryId.trim() : '';
  const effectiveCategoryId = overrideId || item.categoryId || '';
  const effectiveCat = effectiveCategoryId ? categoriesById.get(effectiveCategoryId) : undefined;
  const effectiveCategoryName = effectiveCat?.name || 'Uncategorized';
  const isOverridden = Boolean(overrideId && overrideId !== item.categoryId);

  if (item.available === false) {
    return {
      visible: false,
      effectiveCategoryId,
      effectiveCategoryName,
      isOverridden,
      reason: 'unavailable',
    };
  }
  if (item.showOnWebsite === false) {
    return {
      visible: false,
      effectiveCategoryId,
      effectiveCategoryName,
      isOverridden,
      reason: 'item_hidden',
    };
  }
  if (effectiveCat && getCategoryChannel(effectiveCat) === 'POS_ONLY') {
    return {
      visible: false,
      effectiveCategoryId,
      effectiveCategoryName,
      isOverridden,
      reason: 'pos_only_category',
    };
  }
  return {
    visible: true,
    effectiveCategoryId,
    effectiveCategoryName,
    isOverridden,
  };
}
