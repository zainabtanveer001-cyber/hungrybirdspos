import { useState } from 'react';
import { ArrowDown, ArrowUp, Layers, Search, Star, Tag, Trash2, X } from 'lucide-react';
import {
  cardFavoriteKey,
  moveFavoriteKey,
  pruneFavoriteKeys,
  resolveFavoriteEntries,
  saveFavoriteKeys,
  toggleFavoriteKey,
} from '../lib/favorites';
import { formatAmount } from '../lib/format';
import { formatVariantPriceRange } from '../lib/variants';
import type { MenuCardEntry } from '../lib/variants';
import type { Category } from '../lib/db/types';
import { HorizontalDragScroll } from './HorizontalDragScroll';
import { Modal } from './Modal';

function entryTitle(entry: MenuCardEntry): string {
  return entry.kind === 'group' ? entry.name : entry.item.name;
}

function entryCategoryId(entry: MenuCardEntry): string {
  return entry.kind === 'group' ? entry.categoryId : entry.item.categoryId;
}

function entryPriceLabel(entry: MenuCardEntry): string {
  if (entry.kind === 'group') {
    return formatVariantPriceRange(entry.minPrice, entry.maxPrice, formatAmount);
  }
  return `${formatAmount(entry.item.price)}${entry.item.soldByWeight ? '/kg' : ''}`;
}

function entryMatchesQuery(entry: MenuCardEntry, q: string): boolean {
  if (!q) return true;
  if (entryTitle(entry).toLowerCase().includes(q)) return true;
  if (entry.kind === 'group') {
    return entry.variants.some((v) => v.name.toLowerCase().includes(q) || (v.variantLabel || '').toLowerCase().includes(q));
  }
  if (entry.item.isDeal && entry.item.dealItems?.length) {
    return entry.item.dealItems.some((comp) => comp.name.toLowerCase().includes(q));
  }
  return false;
}

export function FavoritesManagerModal({
  allCards,
  categories,
  favoriteKeys,
  username,
  onClose,
  notify,
}: {
  allCards: MenuCardEntry[];
  categories: Category[];
  favoriteKeys: string[];
  username: string;
  onClose: () => void;
  notify: (message: string) => void;
}) {
  const [draftKeys, setDraftKeys] = useState<string[]>(() => pruneFavoriteKeys(favoriteKeys, allCards));
  const [search, setSearch] = useState('');
  const [filterCat, setFilterCat] = useState('ALL');
  const [saving, setSaving] = useState(false);

  const categoryNames = new Map<string, string>();
  for (const cat of categories) categoryNames.set(cat.id, cat.name);

  const pinnedSet = new Set(draftKeys);
  const pinnedEntries = resolveFavoriteEntries(allCards, draftKeys);
  const normalizedSearch = search.trim().toLowerCase();
  const filteredCatalog = allCards.filter((entry) => {
    if (filterCat !== 'ALL' && entryCategoryId(entry) !== filterCat) return false;
    return entryMatchesQuery(entry, normalizedSearch);
  });

  async function handleSave() {
    if (saving) return;
    setSaving(true);
    try {
      const saved = await saveFavoriteKeys(draftKeys, username, allCards);
      notify(
        saved.length === 0
          ? 'Cleared POS Favorites list.'
          : `Saved ${saved.length} POS favorite ${saved.length === 1 ? 'item' : 'items'}.`,
      );
      onClose();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to save POS Favorites.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title="Manage POS Favorites"
      onClose={onClose}
      closeDisabled={saving}
      wide
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-[#526066]">
            {draftKeys.length} {draftKeys.length === 1 ? 'item' : 'items'} in ★ Favorites
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="px-4 h-10 rounded-[8px] border border-[#788991] bg-white hover:bg-[#eff6ff] text-sm font-medium text-[#273238] transition disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={saving}
              className="px-5 h-10 rounded-[8px] bg-[#2941e0] hover:bg-[#1f35c4] text-white text-sm font-semibold transition disabled:opacity-50 tabular-nums"
            >
              {saving ? 'Saving...' : `Save Favorites (${draftKeys.length})`}
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="flex items-center gap-2 rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-950 font-medium">
          <Star className="w-4 h-4 text-amber-600 fill-amber-500 shrink-0" aria-hidden />
          <span>POS-only — Favorites never appear on the customer website or change sales reports.</span>
        </div>

        <section className="rounded-2xl border border-[#e0edff] bg-[#f8fafd] p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-display text-sm font-semibold text-[#273238] flex items-center gap-1.5">
              <Star className="w-4 h-4 text-amber-600 fill-amber-500" aria-hidden />
              <span>★ Favorites Order ({pinnedEntries.length})</span>
            </h3>
            {pinnedEntries.length > 0 && (
              <button
                type="button"
                onClick={() => setDraftKeys([])}
                className="inline-flex items-center gap-1 px-2.5 min-h-8 rounded-[8px] text-xs font-semibold text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 transition"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden /> Clear all
              </button>
            )}
          </div>

          {pinnedEntries.length === 0 ? (
            <p className="text-xs text-[#616f75] py-2">
              No favorites selected yet. Click the star next to your top-selling items below to pin them here.
            </p>
          ) : (
            <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1 custom-scrollbar">
              {pinnedEntries.map((entry, idx) => {
                const key = cardFavoriteKey(entry);
                const catName = categoryNames.get(entryCategoryId(entry)) || 'Menu';
                return (
                  <div
                    key={key}
                    className="flex items-center justify-between gap-2 bg-white border border-[#e0edff] rounded-xl px-3 py-2"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="w-6 h-6 rounded-full bg-[#eff6ff] text-[#2941e0] text-xs font-bold flex items-center justify-center tabular-nums shrink-0">
                        {idx + 1}
                      </span>
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-[#000000] truncate">{entryTitle(entry)}</p>
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#526066] tabular-nums">
                          <span>{catName}</span>
                          {entry.kind === 'group' && (
                            <span className="px-1.5 py-0.5 rounded-full bg-[#eff6ff] text-[#5b3ee0] font-semibold">
                              {entry.variants.length} options
                            </span>
                          )}
                          {entry.kind === 'single' && entry.item.isDeal && (
                            <span className="px-1.5 py-0.5 rounded-full bg-purple-50 text-purple-800 font-semibold">
                              Deal
                            </span>
                          )}
                          <span className="font-semibold text-[#2941e0]">· {entryPriceLabel(entry)}</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => setDraftKeys((prev) => moveFavoriteKey(prev, key, 'up'))}
                        aria-label={`Move ${entryTitle(entry)} up`}
                        title="Move up"
                        className="w-8 h-8 rounded-[8px] border border-[#d4d4d8] bg-white hover:bg-[#eff6ff] text-[#273238] disabled:opacity-35 flex items-center justify-center transition"
                      >
                        <ArrowUp className="w-3.5 h-3.5" aria-hidden />
                      </button>
                      <button
                        type="button"
                        disabled={idx === pinnedEntries.length - 1}
                        onClick={() => setDraftKeys((prev) => moveFavoriteKey(prev, key, 'down'))}
                        aria-label={`Move ${entryTitle(entry)} down`}
                        title="Move down"
                        className="w-8 h-8 rounded-[8px] border border-[#d4d4d8] bg-white hover:bg-[#eff6ff] text-[#273238] disabled:opacity-35 flex items-center justify-center transition"
                      >
                        <ArrowDown className="w-3.5 h-3.5" aria-hidden />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDraftKeys((prev) => toggleFavoriteKey(prev, key))}
                        aria-label={`Remove ${entryTitle(entry)} from Favorites`}
                        title="Remove from Favorites"
                        className="w-8 h-8 rounded-[8px] border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 flex items-center justify-center transition"
                      >
                        <X className="w-3.5 h-3.5" aria-hidden />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="space-y-2.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <h3 className="font-display text-sm font-semibold text-[#273238]">Pick Items from Menu</h3>
            <div className="relative sm:w-64">
              <Search className="w-4 h-4 text-[#526066] absolute left-3 top-1/2 -translate-y-1/2" aria-hidden />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search dishes or deals..."
                aria-label="Search menu items for favorites"
                className="w-full pl-9 pr-8 h-9 text-xs border border-[#788991] rounded-[8px] bg-white text-[#000000] focus:outline-none focus:ring-2 focus:ring-[#2941e0]"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="Clear favorites search"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded flex items-center justify-center text-[#526066] hover:bg-[#eff6ff]"
                >
                  <X className="w-3.5 h-3.5" aria-hidden />
                </button>
              )}
            </div>
          </div>

          <HorizontalDragScroll
            ariaLabel="Filter menu by category"
            trackClassName="flex gap-1.5 pb-1"
            size="sm"
            contentKey={categories.length}
          >
            <button
              type="button"
              onClick={() => setFilterCat('ALL')}
              aria-pressed={filterCat === 'ALL'}
              className={`px-3 h-8 rounded-[8px] text-xs font-medium whitespace-nowrap border transition ${
                filterCat === 'ALL'
                  ? 'bg-[#2941e0] text-white border-[#2941e0]'
                  : 'bg-white text-[#273238] border-[#788991] hover:bg-[#eff6ff]'
              }`}
            >
              All ({allCards.length})
            </button>
            {categories.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setFilterCat(cat.id)}
                aria-pressed={filterCat === cat.id}
                className={`px-3 h-8 rounded-[8px] text-xs font-medium whitespace-nowrap border transition ${
                  filterCat === cat.id
                    ? 'bg-[#2941e0] text-white border-[#2941e0]'
                    : 'bg-white text-[#273238] border-[#788991] hover:bg-[#eff6ff]'
                }`}
              >
                {cat.name}
              </button>
            ))}
          </HorizontalDragScroll>

          {filteredCatalog.length === 0 ? (
            <p className="text-xs text-[#616f75] py-4 text-center border border-dashed border-[#d4d4d8] rounded-xl">
              No menu items match your filter.
            </p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-64 overflow-y-auto pr-1 custom-scrollbar">
              {filteredCatalog.map((entry) => {
                const key = cardFavoriteKey(entry);
                const pinned = pinnedSet.has(key);
                const catName = categoryNames.get(entryCategoryId(entry)) || 'Uncategorized';
                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={pinned}
                    onClick={() => setDraftKeys((prev) => toggleFavoriteKey(prev, key))}
                    className={`w-full text-left flex items-center justify-between gap-2.5 p-2.5 rounded-xl border transition ${
                      pinned
                        ? 'bg-amber-50/70 border-amber-400 ring-1 ring-amber-400/50'
                        : 'bg-white border-[#e0edff] hover:border-[#2941e0] hover:bg-[#eff6ff]/40'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-[#000000] truncate">{entryTitle(entry)}</p>
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#526066] tabular-nums">
                        <span>{catName}</span>
                        {entry.kind === 'group' && (
                          <span className="inline-flex items-center gap-0.5 text-[#5b3ee0] font-semibold">
                            <Layers className="w-3 h-3" aria-hidden /> {entry.variants.length} options
                          </span>
                        )}
                        {entry.kind === 'single' && entry.item.isDeal && (
                          <span className="inline-flex items-center gap-0.5 text-purple-800 font-semibold">
                            <Tag className="w-3 h-3" aria-hidden /> Deal
                          </span>
                        )}
                        <span className="font-semibold text-[#2941e0]">· {entryPriceLabel(entry)}</span>
                      </div>
                    </div>

                    <span
                      className={`inline-flex items-center gap-1 px-2.5 min-h-8 rounded-[8px] text-xs font-semibold shrink-0 border ${
                        pinned
                          ? 'bg-amber-500 text-white border-amber-600'
                          : 'bg-white text-[#273238] border-[#d4d4d8]'
                      }`}
                    >
                      <Star className={`w-3.5 h-3.5 ${pinned ? 'fill-white' : 'text-[#526066]'}`} aria-hidden />
                      {pinned ? 'Pinned' : 'Pin'}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </Modal>
  );
}
