import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Check, Layers, Minus, Plus, Search, SlidersHorizontal, Star, Tag, X } from 'lucide-react';
import { db } from '../lib/db';
import { formatDealSummary } from '../lib/deals';
import {
  canManageFavorites,
  cardFavoriteKey,
  parseFavoriteKeys,
  POS_FAVORITES_SETTING_KEY,
  resolveFavoriteEntries,
  saveFavoriteKeys,
  toggleFavoriteKey,
} from '../lib/favorites';
import { useLive } from '../lib/useLive';
import { formatAmount } from '../lib/format';
import {
  buildMenuCards,
  formatVariantPriceRange,
  getDistinctVariantImages,
  groupCartQty,
} from '../lib/variants';
import type { MenuCardEntry, MenuVariantGroup } from '../lib/variants';
import { isPosCategory } from '../lib/websiteCatalog';
import type { Category, MenuItem, UserRole } from '../lib/db/types';
import { FavoritesManagerModal } from './FavoritesManagerModal';
import { HorizontalDragScroll } from './HorizontalDragScroll';

const ALL = 'ALL';
const FAVORITES = 'POS_FAVORITES';

interface MenuGridProps {
  onPick: (item: MenuItem) => void;
  onPickGroup?: (group: MenuVariantGroup) => void;
  onDecrement?: (item: MenuItem) => void;
  hasAutoModifiers?: (item: MenuItem) => boolean;
  cartQtyByMenuId?: Record<string, number>;
  lastAddedMenuId?: string | null;
  role?: UserRole;
  username?: string;
  notify?: (message: string) => void;
  initialFavorites?: string[];
}

export function MenuGrid({
  onPick,
  onPickGroup,
  onDecrement,
  hasAutoModifiers,
  cartQtyByMenuId = {},
  lastAddedMenuId = null,
  role,
  username = 'Staff',
  notify,
  initialFavorites,
}: MenuGridProps) {
  const [search, setSearch] = useState('');
  const [userSelectedCategory, setUserSelectedCategory] = useState<string | null>(null);
  const [editingFavorites, setEditingFavorites] = useState(false);
  const [managingFavorites, setManagingFavorites] = useState(false);

  const categories = useLive(() => db.categories.toArray(), []) ?? [];
  const menu = useLive(() => db.menu.toArray(), []) ?? [];
  const rawFavoritesSetting = useLive(() => db.settings.get(POS_FAVORITES_SETTING_KEY), []);

  const allCards = useMemo(() => buildMenuCards(menu), [menu]);

  const canManage = canManageFavorites(role);
  const favoriteKeys =
    rawFavoritesSetting && 'value' in rawFavoritesSetting
      ? parseFavoriteKeys(rawFavoritesSetting.value)
      : (initialFavorites ?? []);
  const favoriteSet = new Set(favoriteKeys);
  const favoriteEntries = resolveFavoriteEntries(allCards, favoriteKeys);
  const selectedCategory =
    userSelectedCategory !== null
      ? userSelectedCategory
      : favoriteEntries.length > 0
        ? FAVORITES
        : ALL;

  const countByCategory = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const entry of allCards) {
      const catId = entry.kind === 'group' ? entry.categoryId : entry.item.categoryId;
      counts[catId] = (counts[catId] || 0) + 1;
    }
    return counts;
  }, [allCards]);

  const posCategories = categories.filter(isPosCategory);

  const grouped = useMemo(() => {
    const query = search.trim();
    const matches = buildMenuCards(menu, query);
    const visibleCats = categories.filter(isPosCategory);
    const known = new Set(visibleCats.map((c) => c.id));
    const entryCategory = (entry: (typeof matches)[number]) =>
      entry.kind === 'group' ? entry.categoryId : entry.item.categoryId;

    const groups = visibleCats
      .filter((c) => query || selectedCategory === ALL || c.id === selectedCategory)
      .map((category) => ({
        category,
        entries: matches.filter((entry) => entryCategory(entry) === category.id),
      }))
      .filter((g) => g.entries.length > 0);

    const orphans = matches.filter((entry) => {
      const catId = entryCategory(entry);
      return !catId || !known.has(catId);
    });
    if (orphans.length) {
      groups.push({ category: { id: 'UNCATEGORIZED', name: 'Uncategorized' } as Category, entries: orphans });
    }
    return groups;
  }, [categories, menu, search, selectedCategory]);

  const displayedGroups =
    !search.trim() && selectedCategory === FAVORITES
      ? favoriteEntries.length > 0
        ? [{ category: { id: FAVORITES, name: '★ Favorites' } as Category, entries: favoriteEntries }]
        : []
      : grouped;

  const showQuickStar = canManage && editingFavorites;

  async function handleToggleFavorite(entry: MenuCardEntry, label: string) {
    const key = cardFavoriteKey(entry);
    const nextKeys = toggleFavoriteKey(favoriteKeys, key);
    const added = nextKeys.includes(key);
    await saveFavoriteKeys(nextKeys, username, allCards);
    notify?.(added ? `Added "${label}" to ★ Favorites.` : `Removed "${label}" from ★ Favorites.`);
  }

  function handleToggleEditMode() {
    setEditingFavorites((prev) => {
      const next = !prev;
      if (next && selectedCategory === FAVORITES && favoriteEntries.length === 0) {
        setUserSelectedCategory(ALL);
      }
      return next;
    });
  }

  return (
    <div className="space-y-4">
      <div className="bg-white p-4 rounded-2xl border border-[#e0edff]">
        <div className="relative">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[#526066]" aria-hidden />
          <input
            id="posMenuSearchInput"
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search menu items... (Press / to focus)"
            aria-label="Search menu items"
            className="w-full pl-10 pr-10 h-10 text-sm text-[#000000] placeholder:text-[#616f75] border border-[#788991] rounded-[10px] bg-white focus:outline-none focus:ring-2 focus:ring-[#2941e0] focus:border-[#2941e0] transition-all"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="Clear menu search"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-[8px] flex items-center justify-center text-[#526066] hover:bg-[#eff6ff] hover:text-[#2941e0] transition-colors"
            >
              <X className="w-4 h-4" aria-hidden />
            </button>
          )}
        </div>
      </div>

      <div className="bg-white p-4 rounded-2xl border border-[#e0edff]">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h3 className="font-display text-xs font-medium uppercase tracking-normal text-[#526066]">
            Menu Categories
          </h3>
          {canManage && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleToggleEditMode}
                aria-pressed={editingFavorites}
                className={`inline-flex items-center gap-1 px-2.5 min-h-8 rounded-[8px] text-xs font-semibold border transition ${
                  editingFavorites
                    ? 'bg-amber-500 text-white border-amber-600'
                    : 'bg-white text-[#273238] border-[#788991] hover:bg-[#eff6ff] hover:text-[#2941e0] hover:border-[#2941e0]'
                }`}
              >
                <Star
                  className={`w-3.5 h-3.5 ${editingFavorites ? 'fill-white text-white' : 'fill-amber-400 text-amber-500'}`}
                  aria-hidden
                />
                {editingFavorites ? 'Done Editing' : 'Edit Favorites'}
              </button>
              <button
                type="button"
                onClick={() => setManagingFavorites(true)}
                className="inline-flex items-center gap-1 px-2.5 min-h-8 rounded-[8px] text-xs font-semibold border border-[#788991] bg-white text-[#273238] hover:bg-[#eff6ff] hover:text-[#2941e0] hover:border-[#2941e0] transition"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden /> Manage &amp; Reorder
              </button>
            </div>
          )}
        </div>
        <HorizontalDragScroll
          ariaLabel="Menu categories"
          trackClassName="flex gap-2 pb-1"
          size="md"
          contentKey={`${posCategories.length}:${favoriteEntries.length}:${canManage ? 1 : 0}`}
        >
          {(canManage || favoriteEntries.length > 0) && (
            <CategoryButton
              label="Favorites"
              icon={
                <Star
                  className={`w-3.5 h-3.5 ${
                    selectedCategory === FAVORITES ? 'fill-white text-white' : 'fill-amber-400 text-amber-500'
                  }`}
                  aria-hidden
                />
              }
              count={favoriteEntries.length}
              active={selectedCategory === FAVORITES}
              onClick={() => setUserSelectedCategory(FAVORITES)}
            />
          )}
          <CategoryButton
            label="All Items"
            count={allCards.length}
            active={selectedCategory === ALL}
            onClick={() => setUserSelectedCategory(ALL)}
          />
          {posCategories.map((cat) => (
            <CategoryButton
              key={cat.id}
              label={cat.name}
              count={countByCategory[cat.id] || 0}
              active={selectedCategory === cat.id}
              onClick={() => setUserSelectedCategory(cat.id)}
            />
          ))}
        </HorizontalDragScroll>
      </div>

      <div className="bg-white p-4 rounded-2xl border border-[#e0edff]">
        {showQuickStar && (
          <div
            role="status"
            className="mb-3 rounded-xl bg-amber-50 border border-amber-300 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950"
          >
            <span className="font-medium">
              <strong className="font-bold">Editing POS Favorites:</strong> Tap any card to pin or unpin it (POS-only, hidden from website).
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setManagingFavorites(true)}
                className="px-2.5 min-h-7 rounded-[8px] bg-white border border-amber-400 text-amber-950 font-semibold hover:bg-amber-100 transition"
              >
                Reorder / Pick
              </button>
              <button
                type="button"
                onClick={() => setEditingFavorites(false)}
                className="px-2.5 min-h-7 rounded-[8px] bg-amber-600 text-white font-semibold hover:bg-amber-700 transition"
              >
                Done
              </button>
            </div>
          </div>
        )}

        {displayedGroups.length === 0 ? (
          <div className="text-center py-6 space-y-2.5">
            <p className="text-[#616f75] text-sm">
              {search.trim()
                ? `No items match "${search.trim()}".`
                : selectedCategory === FAVORITES
                  ? 'No items in ★ Favorites yet. Pin your fast-moving dishes here (POS-only).'
                  : 'No dishes available. Add some in Admin Settings.'}
            </p>
            {search.trim() ? (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="px-4 h-9 rounded-[8px] border border-[#788991] bg-white text-xs font-medium text-[#273238] hover:bg-[#eff6ff] hover:text-[#2941e0] transition"
              >
                Clear search
              </button>
            ) : selectedCategory === FAVORITES ? (
              <div className="flex flex-wrap justify-center gap-2">
                {canManage && (
                  <button
                    type="button"
                    onClick={() => setManagingFavorites(true)}
                    className="px-4 h-9 rounded-[8px] bg-[#2941e0] hover:bg-[#1f35c4] text-white text-xs font-semibold transition"
                  >
                    Pick Favorite Items
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setUserSelectedCategory(ALL)}
                  className="px-4 h-9 rounded-[8px] border border-[#788991] bg-white text-xs font-medium text-[#273238] hover:bg-[#eff6ff] hover:text-[#2941e0] transition"
                >
                  View All Items
                </button>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="space-y-5">
            {displayedGroups.map((group) => (
              <section key={group.category.id}>
                <h4 className="font-display text-base font-medium text-[#273238] mb-2.5 flex items-center gap-2">
                  <span>{group.category.name}</span>
                  <span className="text-xs font-medium text-[#2941e0] bg-[#eff6ff] px-2.5 py-0.5 rounded-[88px] tabular-nums">
                    {group.entries.length}
                  </span>
                </h4>
                <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3">
                  {group.entries.map((entry) => {
                    const favKey = cardFavoriteKey(entry);
                    const isFavorite = favoriteSet.has(favKey);

                    if (entry.kind === 'group') {
                      const groupQty = groupCartQty(entry.variants, cartQtyByMenuId);
                      const justAdded = entry.variants.some((v) => v.id === lastAddedMenuId);
                      return (
                        <article
                          key={entry.groupId}
                          className={`menu-item-card relative w-full text-left rounded-2xl border bg-white overflow-hidden flex flex-col transition-all ${
                            showQuickStar
                              ? isFavorite
                                ? '!border-amber-400 ring-2 ring-amber-400/50'
                                : 'border-[#e0edff]'
                              : justAdded
                                ? '!border-emerald-700 ring-2 ring-emerald-700/35 animate-cart-pop'
                                : groupQty > 0
                                  ? '!border-[#2941e0] ring-1 ring-[#2941e0]/30'
                                  : 'border-[#e0edff]'
                          }`}
                        >
                          {justAdded && !showQuickStar ? (
                            <span
                              role="status"
                              className="pointer-events-none absolute top-2 left-2 z-10 inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-emerald-700 text-white text-[11px] font-bold shadow-sm"
                            >
                              <Check className="w-3 h-3" aria-hidden /> Added
                            </span>
                          ) : (
                            <span className="pointer-events-none absolute top-2 left-2 z-10 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#eff6ff] border border-[#c5b9fa] text-[#5b3ee0] text-[10px] font-bold shadow-sm">
                              <Layers className="w-2.5 h-2.5" aria-hidden /> {entry.variants.length} options
                            </span>
                          )}
                          {showQuickStar ? (
                            <span
                              className={`pointer-events-none absolute top-2 right-2 z-10 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold shadow-sm border ${
                                isFavorite
                                  ? 'bg-amber-500 text-white border-amber-600'
                                  : 'bg-white/95 text-[#273238] border-[#d4d4d8]'
                              }`}
                            >
                              <Star className={`w-3 h-3 ${isFavorite ? 'fill-white' : ''}`} aria-hidden />
                              {isFavorite ? 'Starred' : 'Pin'}
                            </span>
                          ) : (
                            groupQty > 0 && (
                              <span
                                aria-label={`${groupQty} in cart`}
                                className={`pointer-events-none absolute top-2 right-2 z-10 inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[11px] font-bold shadow-sm tabular-nums ${
                                  justAdded ? 'bg-emerald-700 text-white' : 'bg-[#2941e0] text-white'
                                }`}
                              >
                                ×{groupQty} in cart
                              </span>
                            )
                          )}

                          <button
                            type="button"
                            onClick={() =>
                              showQuickStar ? void handleToggleFavorite(entry, entry.name) : onPickGroup?.(entry)
                            }
                            title={
                              showQuickStar
                                ? `${isFavorite ? 'Remove' : 'Add'} ${entry.name} ${isFavorite ? 'from' : 'to'} Favorites`
                                : `Choose option for ${entry.name}`
                            }
                            className="w-full text-left flex-1 flex flex-col focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#2941e0]"
                          >
                            {(() => {
                              const groupImages = getDistinctVariantImages(entry.variants, 4);
                              if (groupImages.length > 1) {
                                return (
                                  <div
                                    data-variant-collage={groupImages.length}
                                    className="w-full h-24 grid grid-cols-2 gap-0.5 bg-[#e0edff] border-b border-[#e0edff] overflow-hidden"
                                  >
                                    {groupImages.map((img, idx) => (
                                      <img
                                        key={img}
                                        src={img}
                                        alt=""
                                        loading="lazy"
                                        className={`w-full h-full object-cover min-h-0 ${
                                          groupImages.length === 3 && idx === 2 ? 'col-span-2' : ''
                                        }`}
                                      />
                                    ))}
                                  </div>
                                );
                              }
                              if (groupImages.length === 1) {
                                return (
                                  <img
                                    src={groupImages[0]}
                                    alt=""
                                    loading="lazy"
                                    className="w-full h-24 object-cover border-b border-[#e0edff]"
                                  />
                                );
                              }
                              return (
                                <div className="w-full h-24 bg-[#eff6ff] flex items-center justify-center text-xs font-medium text-[#526066]">
                                  Menu
                                </div>
                              );
                            })()}
                            <div className="p-3 pb-1.5 flex-1">
                              <h3 className="font-sans font-medium text-sm text-[#000000] leading-snug line-clamp-2 min-h-10">
                                {entry.name}
                              </h3>
                            </div>
                          </button>

                          <div className="px-3 pb-3 pt-1">
                            <div className="flex items-center justify-between gap-2">
                              <p className="text-[#2941e0] font-semibold text-xs sm:text-sm tabular-nums truncate">
                                {formatVariantPriceRange(entry.minPrice, entry.maxPrice, formatAmount)}
                              </p>
                              {showQuickStar ? (
                                <button
                                  type="button"
                                  aria-pressed={isFavorite}
                                  onClick={() => void handleToggleFavorite(entry, entry.name)}
                                  aria-label={`${isFavorite ? 'Remove' : 'Pin'} ${entry.name} ${isFavorite ? 'from' : 'to'} Favorites`}
                                  className={`inline-flex items-center gap-1 px-2.5 min-h-8 rounded-[8px] text-xs font-semibold transition-colors shrink-0 border ${
                                    isFavorite
                                      ? 'bg-amber-500 text-white border-amber-600 hover:bg-amber-600'
                                      : 'bg-[#eff6ff] text-[#2941e0] border-[#e0edff] hover:bg-amber-50 hover:text-amber-900 hover:border-amber-300'
                                  }`}
                                >
                                  <Star className={`w-3.5 h-3.5 ${isFavorite ? 'fill-white' : ''}`} aria-hidden />
                                  {isFavorite ? 'Starred' : 'Add to ★'}
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => onPickGroup?.(entry)}
                                  aria-label={`Choose ${entry.name} option`}
                                  className="inline-flex items-center gap-0.5 px-2.5 min-h-8 rounded-[8px] text-xs font-semibold bg-[#eff6ff] hover:bg-[#2941e0] text-[#2941e0] hover:text-white transition-colors shrink-0"
                                >
                                  Select
                                </button>
                              )}
                            </div>
                          </div>
                        </article>
                      );
                    }

                    const item = entry.item;
                    const inCartQty = cartQtyByMenuId[item.id] || 0;
                    const justAdded = lastAddedMenuId === item.id;
                    const dealSavings =
                      item.isDeal && item.regularPrice && item.regularPrice > item.price
                        ? Math.round((item.regularPrice - item.price) * 100) / 100
                        : 0;
                    const dealPreview = item.isDeal && item.dealItems?.length ? formatDealSummary(item.dealItems) : '';
                    const hasModifiers = hasAutoModifiers
                      ? hasAutoModifiers(item)
                      : Boolean(item.modifierGroups?.length);
                    return (
                      <article
                        key={item.id}
                        className={`menu-item-card relative w-full text-left rounded-2xl border bg-white overflow-hidden flex flex-col transition-all ${
                          showQuickStar
                            ? isFavorite
                              ? '!border-amber-400 ring-2 ring-amber-400/50'
                              : 'border-[#e0edff]'
                            : justAdded
                              ? '!border-emerald-700 ring-2 ring-emerald-700/35 animate-cart-pop'
                              : inCartQty > 0
                                ? '!border-[#2941e0] ring-1 ring-[#2941e0]/30'
                                : 'border-[#e0edff]'
                        }`}
                      >
                        {justAdded && !showQuickStar ? (
                          <span
                            role="status"
                            className="pointer-events-none absolute top-2 left-2 z-10 inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-emerald-700 text-white text-[11px] font-bold shadow-sm"
                          >
                            <Check className="w-3 h-3" aria-hidden /> Added
                          </span>
                        ) : item.isDeal ? (
                          <span className="pointer-events-none absolute top-2 left-2 z-10 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-purple-50 border border-purple-200 text-purple-800 text-[10px] font-bold shadow-sm">
                            <Tag className="w-2.5 h-2.5" aria-hidden /> Deal
                          </span>
                        ) : item.soldByWeight ? (
                          <span className="pointer-events-none absolute top-2 left-2 z-10 inline-flex items-center px-2 py-0.5 rounded-full bg-amber-50 border border-amber-300 text-amber-900 text-[10px] font-bold shadow-sm">
                            Per kg
                          </span>
                        ) : null}
                        {showQuickStar ? (
                          <span
                            className={`pointer-events-none absolute top-2 right-2 z-10 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold shadow-sm border ${
                              isFavorite
                                ? 'bg-amber-500 text-white border-amber-600'
                                : 'bg-white/95 text-[#273238] border-[#d4d4d8]'
                            }`}
                          >
                            <Star className={`w-3 h-3 ${isFavorite ? 'fill-white' : ''}`} aria-hidden />
                            {isFavorite ? 'Starred' : 'Pin'}
                          </span>
                        ) : (
                          inCartQty > 0 && (
                            <span
                              aria-label={`${inCartQty} in cart`}
                              className={`pointer-events-none absolute top-2 right-2 z-10 inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[11px] font-bold shadow-sm tabular-nums ${
                                justAdded ? 'bg-emerald-700 text-white' : 'bg-[#2941e0] text-white'
                              }`}
                            >
                              ×{inCartQty} in cart
                            </span>
                          )
                        )}

                        <button
                          type="button"
                          onClick={() =>
                            showQuickStar ? void handleToggleFavorite(entry, item.name) : onPick(item)
                          }
                          title={
                            showQuickStar
                              ? `${isFavorite ? 'Remove' : 'Add'} ${item.name} ${isFavorite ? 'from' : 'to'} Favorites`
                              : item.soldByWeight
                                ? `Weigh & add ${item.name}`
                                : hasModifiers
                                  ? `Customize & add ${item.name}`
                                  : `Add ${item.name} to the order`
                          }
                          className="w-full text-left flex-1 flex flex-col focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#2941e0]"
                        >
                          {item.imageUrl ? (
                            <img
                              src={item.imageUrl}
                              alt=""
                              loading="lazy"
                              className="w-full h-24 object-cover border-b border-[#e0edff]"
                            />
                          ) : (
                            <div className="w-full h-24 bg-[#eff6ff] flex items-center justify-center text-xs font-medium text-[#526066]">
                              Menu
                            </div>
                          )}
                          <div className="p-3 pb-1.5 flex-1">
                            <h3 className="font-sans font-medium text-sm text-[#000000] leading-snug line-clamp-2 min-h-10">
                              {item.name}
                            </h3>
                            {dealPreview && (
                              <p className="text-[11px] text-[#526066] mt-0.5 line-clamp-2 leading-snug">
                                {dealPreview}
                              </p>
                            )}
                          </div>
                        </button>

                        <div className="px-3 pb-3 pt-1 space-y-2">
                          {showQuickStar ? (
                            <div className="flex items-center justify-between gap-2">
                              <div className="min-w-0">
                                <p className="text-[#2941e0] font-semibold text-sm tabular-nums">
                                  {formatAmount(item.price)}{item.soldByWeight ? '/kg' : ''}
                                </p>
                              </div>
                              <button
                                type="button"
                                aria-pressed={isFavorite}
                                onClick={() => void handleToggleFavorite(entry, item.name)}
                                aria-label={`${isFavorite ? 'Remove' : 'Pin'} ${item.name} ${isFavorite ? 'from' : 'to'} Favorites`}
                                className={`inline-flex items-center gap-1 px-2.5 min-h-8 rounded-[8px] text-xs font-semibold transition-colors shrink-0 border ${
                                  isFavorite
                                    ? 'bg-amber-500 text-white border-amber-600 hover:bg-amber-600'
                                    : 'bg-[#eff6ff] text-[#2941e0] border-[#e0edff] hover:bg-amber-50 hover:text-amber-900 hover:border-amber-300'
                                }`}
                              >
                                <Star className={`w-3.5 h-3.5 ${isFavorite ? 'fill-white' : ''}`} aria-hidden />
                                {isFavorite ? 'Starred' : 'Add to ★'}
                              </button>
                            </div>
                          ) : inCartQty > 0 ? (
                            <>
                              <div className="flex flex-wrap items-baseline gap-1.5">
                                <p className="text-[#2941e0] font-semibold text-sm tabular-nums">
                                  {formatAmount(item.price)}{item.soldByWeight ? '/kg' : ''}
                                </p>
                                {dealSavings > 0 && (
                                  <>
                                    <span className="text-[11px] line-through text-[#616f75] tabular-nums">
                                      {formatAmount(item.regularPrice!)}
                                    </span>
                                    <span className="px-1.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-bold tabular-nums">
                                      Save {formatAmount(dealSavings)}
                                    </span>
                                  </>
                                )}
                              </div>
                              <div
                                role="group"
                                aria-label={`Quantity in cart for ${item.name}`}
                                className="flex items-center justify-between gap-1 bg-[#eff6ff] border border-[#e0edff] rounded-[10px] p-1"
                              >
                                <button
                                  type="button"
                                  onClick={() => onDecrement?.(item)}
                                  aria-label={`Decrease ${item.name}`}
                                  className="w-9 h-9 rounded-[8px] bg-red-600 hover:bg-red-700 text-white flex items-center justify-center transition-colors shrink-0"
                                >
                                  <Minus className="w-4 h-4" aria-hidden />
                                </button>
                                <span className="font-display font-bold text-sm text-[#000000] tabular-nums text-center min-w-6">
                                  {inCartQty}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => onPick(item)}
                                  aria-label={
                                    item.soldByWeight
                                      ? `Weigh and add another ${item.name}`
                                      : hasModifiers
                                        ? `Customize and add another ${item.name}`
                                        : `Increase ${item.name}`
                                  }
                                  className="w-9 h-9 rounded-[8px] bg-emerald-700 hover:bg-emerald-800 text-white flex items-center justify-center transition-colors shrink-0"
                                >
                                  <Plus className="w-4 h-4" aria-hidden />
                                </button>
                              </div>
                            </>
                          ) : (
                            <div className="flex items-center justify-between gap-2">
                              <div className="min-w-0">
                                <p className="text-[#2941e0] font-semibold text-sm tabular-nums">
                                  {formatAmount(item.price)}{item.soldByWeight ? '/kg' : ''}
                                </p>
                                {dealSavings > 0 && (
                                  <div className="flex flex-wrap items-center gap-1 mt-0.5 text-[10px] tabular-nums">
                                    <span className="line-through text-[#616f75]">
                                      {formatAmount(item.regularPrice!)}
                                    </span>
                                    <span className="px-1.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 font-bold">
                                      Save {formatAmount(dealSavings)}
                                    </span>
                                  </div>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() => onPick(item)}
                                aria-label={item.soldByWeight ? `Weigh and add ${item.name}` : `Add ${item.name} to cart`}
                                className="inline-flex items-center gap-0.5 px-2.5 min-h-8 rounded-[8px] text-xs font-semibold bg-[#eff6ff] hover:bg-[#2941e0] text-[#2941e0] hover:text-white transition-colors shrink-0"
                              >
                                <Plus className="w-3.5 h-3.5" aria-hidden /> {item.soldByWeight ? 'Weigh' : 'Add'}
                              </button>
                            </div>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>

      {managingFavorites && canManage && (
        <FavoritesManagerModal
          allCards={allCards}
          categories={categories}
          favoriteKeys={favoriteKeys}
          username={username}
          onClose={() => setManagingFavorites(false)}
          notify={(msg) => notify?.(msg)}
        />
      )}
    </div>
  );
}

function CategoryButton({ label, icon, count, active, onClick }: {
  label: string;
  icon?: ReactNode;
  count: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`px-4 h-10 rounded-[8px] text-sm whitespace-nowrap font-medium border transition-all duration-150 flex items-center gap-1.5 ${
        active
          ? 'bg-[#2941e0] text-white border-[#2941e0]'
          : 'bg-white text-[#273238] border-[#788991] hover:bg-[#eff6ff] hover:text-[#2941e0] hover:border-[#2941e0]'
      }`}
    >
      {icon}
      <span>{label}</span>
      {count > 0 && (
        <span
          className={`text-xs px-2 py-0.5 rounded-[88px] font-mono tabular-nums ${
            active ? 'bg-white/20 text-white' : 'bg-[#eff6ff] text-[#2941e0]'
          }`}
        >
          {count}
        </span>
      )}
    </button>
  );
}
