import { useImperativeHandle, useRef, useState } from 'react';
import type { Ref } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ImagePlus,
  Minus,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Tag,
  Trash2,
} from 'lucide-react';
import {
  DEFAULT_TARGET_MARGIN_PERCENT,
  componentMultiplier,
  computeDealMetrics,
  dealPriceFromDiscountPercent,
  dealPriceFromDiscountRs,
  formatDealSummary,
} from '../lib/deals';
import { formatAmount } from '../lib/format';
import { compressImageFile, saveCategory, saveDealItem } from '../lib/menu';
import {
  getCategoryChannel,
  isPosCategory,
  isWebsiteCategory,
  resolveWebsiteVisibility,
} from '../lib/websiteCatalog';
import type {
  Category,
  DealComponent,
  InventoryItem,
  MenuItem,
  Recipe,
} from '../lib/db/types';

const INPUT =
  'p-2.5 text-xs ring-1 ring-gray-200 rounded-xl bg-gray-50/50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-purple-500 shadow-inner min-w-0';

function defaultDealsCategoryId(categories: readonly Category[]): string {
  const posCats = categories.filter(isPosCategory);
  const match = posCats.find((c) => /^deals?$/i.test(c.name.trim()));
  return match?.id || posCats[0]?.id || categories[0]?.id || '';
}

function formatNumInput(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '';
  return String(Math.round(value * 100) / 100);
}

function formatPctInput(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '';
  return String(Math.round(value * 10) / 10);
}

export interface DealMakerHandle {
  editDeal: (deal: MenuItem) => void;
  clearIfEditing: (dealId: string) => void;
}

export function DealMakerSection({
  menu,
  categories,
  recipes,
  inventory,
  username,
  notify,
  initialDeal = null,
  actionRef,
  onDeleteDeal,
}: {
  menu: MenuItem[];
  categories: Category[];
  recipes: Recipe[];
  inventory: InventoryItem[];
  username: string;
  notify: (message: string) => void;
  initialDeal?: MenuItem | null;
  actionRef?: Ref<DealMakerHandle>;
  onDeleteDeal: (deal: MenuItem) => void;
}) {
  const initComps = (initialDeal?.dealItems || []).map((c) => ({
    ...c,
    fallbackRecipes: c.fallbackRecipes?.map((r) => ({ ...r })),
  }));
  const initPrice = Number(initialDeal?.price) || 0;
  const initRegular = Number(initialDeal?.regularPrice) || 0;
  const initDiff = initRegular > initPrice && initPrice > 0 ? initRegular - initPrice : 0;
  const initPct = initRegular > 0 && initDiff > 0 ? (initDiff / initRegular) * 100 : 0;
  const initAutoDesc = `Includes: ${formatDealSummary(initComps)}`;

  const [open, setOpen] = useState(Boolean(initialDeal));
  const [editingDealId, setEditingDealId] = useState<string | null>(initialDeal?.id ?? null);
  const [editingDealLabel, setEditingDealLabel] = useState(initialDeal?.name ?? '');
  const [dealName, setDealName] = useState(initialDeal?.name || '');
  const [categoryId, setCategoryId] = useState(initialDeal?.categoryId || '');
  const [showOnWebsite, setShowOnWebsite] = useState(initialDeal?.showOnWebsite !== false);
  const [websiteCategoryId, setWebsiteCategoryId] = useState(initialDeal?.websiteCategoryId || '');
  const [imageUrl, setImageUrl] = useState(initialDeal?.imageUrl || '');
  const [description, setDescription] = useState(
    initialDeal?.description && initialDeal.description !== initAutoDesc ? initialDeal.description : '',
  );
  const [components, setComponents] = useState<DealComponent[]>(initComps);
  const [itemSearch, setItemSearch] = useState('');
  const [targetMarginText, setTargetMarginText] = useState(String(DEFAULT_TARGET_MARGIN_PERCENT));
  const [dealPriceText, setDealPriceText] = useState(formatNumInput(initPrice));
  const [discountRsText, setDiscountRsText] = useState(formatNumInput(initDiff));
  const [discountPctText, setDiscountPctText] = useState(formatPctInput(initPct));
  const [compressingImage, setCompressingImage] = useState(false);
  const [creatingDealsCat, setCreatingDealsCat] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const sectionRef = useRef<HTMLElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);

  const menuById = new Map<string, MenuItem>(menu.map((m) => [m.id, m]));
  const categoryNameById = new Map<string, string>(categories.map((c) => [c.id, c.name]));
  const categoriesById = new Map<string, Category>(categories.map((c) => [c.id, c]));
  const inventoryById = new Map<string, InventoryItem>(inventory.map((i) => [i.id, i]));
  const recipeCountByMenu = new Map<string, number>();
  for (const r of recipes) {
    recipeCountByMenu.set(r.menuItemId, (recipeCountByMenu.get(r.menuItemId) || 0) + 1);
  }

  const savedDeals = menu
    .filter((m) => m.isDeal)
    .sort((a, b) => (a.name || '').localeCompare(b.name || ''));

  const hasDealsCategory = categories.some((c) => /^deals?$/i.test(c.name.trim()));
  const parsedTargetMargin =
    targetMarginText.trim() === '' ? DEFAULT_TARGET_MARGIN_PERCENT : Number(targetMarginText);
  const parsedDealPrice = Number(dealPriceText) || 0;

  const metrics = computeDealMetrics(
    components,
    menuById,
    recipes,
    inventoryById,
    parsedDealPrice,
    parsedTargetMargin,
  );

  function loadDealForEdit(deal: MenuItem) {
    const loadedComps = (deal.dealItems || []).map((c) => ({
      ...c,
      fallbackRecipes: c.fallbackRecipes?.map((r) => ({ ...r })),
    }));
    const savedPrice = Number(deal.price) || 0;
    const savedRegular = Number(deal.regularPrice) || 0;
    const savedDiff = savedRegular > savedPrice && savedPrice > 0 ? savedRegular - savedPrice : 0;
    const savedPct = savedRegular > 0 && savedDiff > 0 ? (savedDiff / savedRegular) * 100 : 0;
    setOpen(true);
    setEditingDealId(deal.id);
    setEditingDealLabel(deal.name || '');
    setDealName(deal.name || '');
    setCategoryId(deal.categoryId || '');
    setShowOnWebsite(deal.showOnWebsite !== false);
    setWebsiteCategoryId(deal.websiteCategoryId || '');
    setImageUrl(deal.imageUrl || '');
    const autoDesc = `Includes: ${formatDealSummary(loadedComps)}`;
    setDescription(deal.description === autoDesc ? '' : (deal.description || ''));
    setComponents(loadedComps);
    setDealPriceText(formatNumInput(savedPrice));
    setDiscountRsText(formatNumInput(savedDiff));
    setDiscountPctText(formatPctInput(savedPct));
    sectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function resetForm() {
    setEditingDealId(null);
    setEditingDealLabel('');
    setDealName('');
    setCategoryId(defaultDealsCategoryId(categories));
    setShowOnWebsite(true);
    setWebsiteCategoryId('');
    setImageUrl('');
    setDescription('');
    setComponents([]);
    setItemSearch('');
    setDealPriceText('');
    setDiscountRsText('');
    setDiscountPctText('');
  }

  useImperativeHandle(actionRef, () => ({
    editDeal: loadDealForEdit,
    clearIfEditing: (dealId: string) => {
      if (editingDealId === dealId) resetForm();
    },
  }));

  function computeRegularTotalFor(nextComps: readonly DealComponent[]): number {
    let total = 0;
    for (const c of nextComps) {
      const price = Number(menuById.get(c.menuItemId)?.price) || 0;
      total += price * componentMultiplier(c);
    }
    return Math.round(total * 100) / 100;
  }

  function syncDiscountTexts(nextPrice: number, regularTotal: number) {
    if (regularTotal <= 0 || nextPrice <= 0) {
      setDiscountRsText('');
      setDiscountPctText('');
      return;
    }
    const diff = Math.max(0, Math.round((regularTotal - nextPrice) * 100) / 100);
    const pct = Math.max(0, Math.round((diff / regularTotal) * 1000) / 10);
    setDiscountRsText(formatNumInput(diff));
    setDiscountPctText(formatPctInput(pct));
  }

  function openNewDealForm() {
    resetForm();
    setOpen(true);
  }

  function addComponent(dish: MenuItem) {
    const existingIdx = components.findIndex(
      (c) => c.menuItemId === dish.id && (!dish.soldByWeight || c.weightKg === 1),
    );
    const next =
      existingIdx >= 0
        ? components.map((c, idx) =>
            idx === existingIdx ? { ...c, qty: Math.round((c.qty + 1) * 1000) / 1000 } : c,
          )
        : [
            ...components,
            {
              menuItemId: dish.id,
              name: dish.name,
              qty: 1,
              ...(dish.soldByWeight ? { weightKg: 1 } : {}),
            },
          ];
    setComponents(next);
    const nextReg = computeRegularTotalFor(next);
    const curPrice = Number(dealPriceText) || 0;
    if (curPrice > 0) syncDiscountTexts(curPrice, nextReg);
  }

  function updateComponentQty(index: number, nextQty: number) {
    const next =
      nextQty <= 0
        ? components.filter((_, idx) => idx !== index)
        : components.map((c, idx) => (idx === index ? { ...c, qty: nextQty } : c));
    setComponents(next);
    const nextReg = computeRegularTotalFor(next);
    const curPrice = Number(dealPriceText) || 0;
    if (curPrice > 0) syncDiscountTexts(curPrice, nextReg);
  }

  function updateComponentWeight(index: number, nextWeightKg: number) {
    const next = components.map((c, idx) =>
      idx === index ? { ...c, weightKg: Math.max(0.05, Math.round(nextWeightKg * 1000) / 1000) } : c,
    );
    setComponents(next);
    const nextReg = computeRegularTotalFor(next);
    const curPrice = Number(dealPriceText) || 0;
    if (curPrice > 0) syncDiscountTexts(curPrice, nextReg);
  }

  function handleDealPriceInput(raw: string) {
    setDealPriceText(raw);
    const val = Number(raw);
    if (!raw.trim() || !Number.isFinite(val) || val < 0) {
      setDiscountRsText('');
      setDiscountPctText('');
      return;
    }
    syncDiscountTexts(val, metrics.regularTotal);
  }

  function handleDiscountRsInput(raw: string) {
    setDiscountRsText(raw);
    if (!raw.trim()) {
      setDealPriceText(formatNumInput(metrics.regularTotal));
      setDiscountPctText('');
      return;
    }
    const disc = Math.max(0, Number(raw) || 0);
    const nextPrice = dealPriceFromDiscountRs(metrics.regularTotal, disc);
    setDealPriceText(formatNumInput(nextPrice));
    const pct = metrics.regularTotal > 0 ? ((metrics.regularTotal - nextPrice) / metrics.regularTotal) * 100 : 0;
    setDiscountPctText(formatPctInput(pct));
  }

  function handleDiscountPctInput(raw: string) {
    setDiscountPctText(raw);
    if (!raw.trim()) {
      setDealPriceText(formatNumInput(metrics.regularTotal));
      setDiscountRsText('');
      return;
    }
    const pct = Math.min(100, Math.max(0, Number(raw) || 0));
    const nextPrice = dealPriceFromDiscountPercent(metrics.regularTotal, pct);
    setDealPriceText(formatNumInput(nextPrice));
    setDiscountRsText(formatNumInput(Math.max(0, metrics.regularTotal - nextPrice)));
  }

  async function createDealsCategory() {
    setCreatingDealsCat(true);
    try {
      const cat = await saveCategory('Deals', username);
      setCategoryId(cat.id);
      notify('Created "Deals" category.');
    } catch (err) {
      notify((err as Error).message || 'Could not create category.');
    } finally {
      setCreatingDealsCat(false);
    }
  }

  async function handleImageFile(file: File | undefined) {
    if (!file) return;
    setCompressingImage(true);
    try {
      const compressed = await compressImageFile(file);
      setImageUrl(compressed);
      notify(`Photo ready for "${dealName.trim() || 'deal'}".`);
    } catch (err) {
      notify((err as Error).message || 'Could not process image.');
    } finally {
      setCompressingImage(false);
      if (imageInputRef.current) imageInputRef.current.value = '';
    }
  }

  async function handleSaveDeal() {
    setSaving(true);
    try {
      const effectiveCategoryId = categoryId || defaultDealsCategoryId(categories);
      await saveDealItem(
        {
          name: dealName,
          price: dealPriceText,
          categoryId: effectiveCategoryId,
          showOnWebsite,
          websiteCategoryId,
          imageUrl,
          description,
          components: components.map((c) => ({
            menuItemId: c.menuItemId,
            qty: c.qty,
            ...(c.weightKg ? { weightKg: c.weightKg } : {}),
          })),
        },
        username,
        editingDealId ?? undefined,
      );
      notify(editingDealId ? `Deal "${dealName.trim()}" updated.` : `Deal "${dealName.trim()}" added to the menu.`);
      resetForm();
    } catch (err) {
      notify((err as Error).message || 'Could not save deal.');
    } finally {
      setSaving(false);
    }
  }

  const query = itemSearch.trim().toLowerCase();
  const selectableDishes = menu
    .filter((m) => !m.isDeal)
    .filter((m) => {
      if (!query) return true;
      const cat = categoryNameById.get(m.categoryId) || '';
      return m.name.toLowerCase().includes(query) || cat.toLowerCase().includes(query);
    })
    .sort((a, b) => (a.name || '').localeCompare(b.name || ''));

  const autoDescriptionPreview =
    components.length > 0 ? `Includes: ${formatDealSummary(components)}` : 'Optional description (auto-fills from items)';

  return (
    <section
      ref={sectionRef}
      className="rounded-xl border border-purple-200 bg-purple-50/30 p-3 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex items-center gap-2 text-left min-w-0"
        >
          {open ? (
            <ChevronDown className="w-4 h-4 text-purple-700 shrink-0" aria-hidden />
          ) : (
            <ChevronRight className="w-4 h-4 text-purple-700 shrink-0" aria-hidden />
          )}
          <span className="inline-flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-purple-900">
            <Tag className="w-3.5 h-3.5" aria-hidden />
            Custom Deals / Combos ({savedDeals.length})
          </span>
        </button>

        <button
          type="button"
          onClick={openNewDealForm}
          className="bg-purple-600 hover:bg-purple-700 text-white text-[11px] font-bold px-2.5 py-1.5 rounded-lg flex items-center gap-1 shrink-0"
        >
          <Plus className="w-3.5 h-3.5" aria-hidden /> New Deal
        </button>
      </div>

      {!open && savedDeals.length === 0 && (
        <p className="text-[11px] text-gray-600 pl-6">
          Bundle existing dishes into fixed combos with live ingredient cost, break-even discount limits, and automatic recipe deduction.
        </p>
      )}

      {open && (
        <div className="space-y-3 bg-white rounded-xl border border-purple-100 p-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-bold text-gray-900 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-purple-600" aria-hidden />
              {editingDealId ? `Editing deal "${editingDealLabel}"` : 'Create a Custom Deal'}
            </h4>
            {(editingDealId || dealName || components.length > 0) && (
              <button
                type="button"
                onClick={resetForm}
                className="text-[11px] font-bold text-gray-500 hover:text-purple-700"
              >
                {editingDealId ? 'Cancel edit' : 'Clear draft'}
              </button>
            )}
          </div>

          {/* 1. Deal Metadata */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input
              type="text"
              value={dealName}
              onChange={(e) => setDealName(e.target.value)}
              placeholder="Deal name (e.g. Family Deal 1)"
              aria-label="Deal name"
              className={INPUT}
            />
            <div className="flex gap-1.5 min-w-0">
              <select
                value={categoryId || defaultDealsCategoryId(categories)}
                onChange={(e) => setCategoryId(e.target.value)}
                aria-label="Deal category"
                className={`${INPUT} flex-1`}
              >
                <option value="">Select category...</option>
                {categories
                  .filter((c) => isPosCategory(c) || c.id === categoryId)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </select>
              {!hasDealsCategory && (
                <button
                  type="button"
                  disabled={creatingDealsCat}
                  onClick={() => void createDealsCategory()}
                  className="bg-purple-50 hover:bg-purple-100 text-purple-800 border border-purple-200 text-[10px] font-bold px-2 py-1.5 rounded-xl whitespace-nowrap shrink-0"
                >
                  + &quot;Deals&quot; cat
                </button>
              )}
            </div>
          </div>

          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={autoDescriptionPreview}
            aria-label="Deal description"
            className={`${INPUT} w-full`}
          />

          <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-2.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex items-center gap-2 text-xs font-bold text-gray-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showOnWebsite}
                  onChange={(e) => setShowOnWebsite(e.target.checked)}
                  aria-label="Show deal on website"
                  className="rounded accent-emerald-600 w-4 h-4"
                />
                <span>Show Deal on Website</span>
              </label>
              <select
                value={websiteCategoryId}
                onChange={(e) => setWebsiteCategoryId(e.target.value)}
                aria-label="Deal website category"
                className={`${INPUT} sm:min-w-[200px]`}
              >
                <option value="">Same as POS category (default)</option>
                {categories
                  .filter((c) => isWebsiteCategory(c) || c.id === websiteCategoryId)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                      {getCategoryChannel(c) === 'WEBSITE_ONLY' ? ' (Website Only)' : ''}
                    </option>
                  ))}
              </select>
            </div>
            {showOnWebsite &&
              !websiteCategoryId &&
              getCategoryChannel(categoriesById.get(categoryId || defaultDealsCategoryId(categories))) === 'POS_ONLY' && (
                <p className="text-[11px] font-medium text-amber-800">
                  Selected POS category is POS Only — choose a Website category above to publish this deal online.
                </p>
              )}
          </div>

          <div className="flex flex-col sm:flex-row gap-2">
            <button
              type="button"
              onClick={() => imageInputRef.current?.click()}
              disabled={compressingImage}
              className="bg-purple-50 hover:bg-purple-100 text-purple-800 border border-purple-200 text-xs font-bold px-3 py-2 rounded-xl flex items-center justify-center gap-1.5 shrink-0 disabled:opacity-50"
            >
              <ImagePlus className="w-3.5 h-3.5" aria-hidden />
              {compressingImage ? 'Compressing…' : imageUrl ? 'Change Photo' : 'Deal Photo'}
            </button>
            <input
              ref={imageInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              aria-label="Upload deal photo"
              onChange={(e) => void handleImageFile(e.target.files?.[0])}
            />
            <input
              type="url"
              value={imageUrl.startsWith('data:image/') ? '' : imageUrl}
              onChange={(e) => setImageUrl(e.target.value)}
              placeholder={
                imageUrl.startsWith('data:image/')
                  ? 'Compressed deal photo attached (paste URL to replace)'
                  : 'Or paste deal photo URL (optional)'
              }
              aria-label="Deal image URL"
              className={`${INPUT} flex-1`}
            />
            {imageUrl && (
              <button
                type="button"
                onClick={() => setImageUrl('')}
                className="text-[11px] font-bold text-red-600 hover:bg-red-50 px-2.5 py-1.5 rounded-xl border border-red-200 shrink-0"
              >
                Remove
              </button>
            )}
          </div>

          {/* 2. Item Picker + Selected Deal Items */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <div className="border border-gray-200 rounded-xl p-2.5 space-y-2 bg-gray-50/50">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-black uppercase tracking-wider text-gray-700">
                  Pick Existing Items
                </span>
                <span className="text-[10px] text-gray-500">{selectableDishes.length} available</span>
              </div>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-gray-400 absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden />
                <input
                  type="text"
                  value={itemSearch}
                  onChange={(e) => setItemSearch(e.target.value)}
                  placeholder="Search burgers, pizzas, drinks..."
                  aria-label="Search menu items to add to deal"
                  className={`${INPUT} w-full pl-8 bg-white`}
                />
              </div>
              <ul className="max-h-48 overflow-y-auto custom-scrollbar space-y-1 pr-1">
                {selectableDishes.length === 0 ? (
                  <li className="text-[11px] text-gray-400 text-center py-4">
                    No matching dishes found.
                  </li>
                ) : (
                  selectableDishes.map((dish) => {
                    const recipeCount = recipeCountByMenu.get(dish.id) || 0;
                    return (
                      <li
                        key={dish.id}
                        className="flex items-center justify-between gap-2 bg-white px-2.5 py-1.5 rounded-lg border border-gray-200 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="font-semibold text-gray-800 truncate">{dish.name}</div>
                          <div className="text-[10px] text-gray-500 flex items-center gap-1.5 flex-wrap">
                            <span className="tabular-nums font-semibold text-purple-800">
                              {formatAmount(dish.price)}{dish.soldByWeight ? '/kg' : ''}
                            </span>
                            <span>· {categoryNameById.get(dish.categoryId) || 'Uncategorized'}</span>
                            <span className={recipeCount === 0 ? 'text-amber-700 font-semibold' : ''}>
                              · {recipeCount === 0 ? 'No recipe' : `${recipeCount} ing.`}
                            </span>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => addComponent(dish)}
                          aria-label={`Add ${dish.name} to deal`}
                          className="px-2 py-1 rounded-lg bg-purple-50 hover:bg-purple-600 text-purple-800 hover:text-white border border-purple-200 text-[11px] font-bold flex items-center gap-0.5 shrink-0 transition"
                        >
                          <Plus className="w-3 h-3" aria-hidden /> Add
                        </button>
                      </li>
                    );
                  })
                )}
              </ul>
            </div>

            <div className="border border-purple-200 rounded-xl p-2.5 space-y-2 bg-purple-50/20">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-black uppercase tracking-wider text-purple-900">
                  Included in Deal ({metrics.totalItemCount})
                </span>
                <span className="text-[11px] font-bold text-gray-700 tabular-nums">
                  Menu total: {formatAmount(metrics.regularTotal)}
                </span>
              </div>

              {components.length === 0 ? (
                <p className="text-[11px] text-gray-500 py-8 text-center">
                  Tap &quot;+ Add&quot; on items from the left to build this deal.
                </p>
              ) : (
                <ul className="max-h-56 overflow-y-auto custom-scrollbar space-y-1.5 pr-1">
                  {components.map((comp, idx) => {
                    const liveDish = menuById.get(comp.menuItemId);
                    const isWeighted = Boolean(liveDish?.soldByWeight || comp.weightKg);
                    const unitPrice = Number(liveDish?.price) || 0;
                    const lineRegular = Math.round(unitPrice * componentMultiplier(comp) * 100) / 100;

                    return (
                      <li
                        key={`${comp.menuItemId}-${idx}`}
                        className="bg-white rounded-lg border border-purple-100 px-2.5 py-2 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-bold text-gray-800 truncate">
                              {liveDish?.name || comp.name}
                            </p>
                            <p className="text-[10px] text-gray-500 tabular-nums">
                              {formatAmount(unitPrice)}{isWeighted ? '/kg' : ' each'} → Reg: {formatAmount(lineRegular)}
                            </p>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => updateComponentQty(idx, comp.qty - 1)}
                              aria-label={`Decrease ${comp.name} quantity in deal`}
                              className="w-6 h-6 rounded bg-red-50 hover:bg-red-100 text-red-700 flex items-center justify-center"
                            >
                              <Minus className="w-3 h-3" aria-hidden />
                            </button>
                            <span className="w-6 text-center text-xs font-bold tabular-nums text-gray-900">
                              {comp.qty}
                            </span>
                            <button
                              type="button"
                              onClick={() => updateComponentQty(idx, comp.qty + 1)}
                              aria-label={`Increase ${comp.name} quantity in deal`}
                              className="w-6 h-6 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-700 flex items-center justify-center"
                            >
                              <Plus className="w-3 h-3" aria-hidden />
                            </button>
                            <button
                              type="button"
                              onClick={() => updateComponentQty(idx, 0)}
                              aria-label={`Remove ${comp.name} from deal`}
                              className="w-6 h-6 rounded bg-gray-100 hover:bg-red-100 text-gray-600 hover:text-red-700 flex items-center justify-center ml-0.5"
                            >
                              <Trash2 className="w-3 h-3" aria-hidden />
                            </button>
                          </div>
                        </div>

                        {isWeighted && (
                          <div className="flex items-center gap-2 text-[11px]">
                            <label className="text-gray-600 font-medium">Weight per unit (kg):</label>
                            <input
                              type="number"
                              min={0.05}
                              step="0.05"
                              value={comp.weightKg ?? 1}
                              onChange={(e) => updateComponentWeight(idx, Number(e.target.value) || 0.05)}
                              aria-label={`${comp.name} weight in kg`}
                              className={`${INPUT} w-20 py-1`}
                            />
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>

          {/* 3. Live Cost & Discount Calculator */}
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/30 p-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[10px] font-black uppercase tracking-wider text-indigo-950">
                Live Cost &amp; Discount Calculator
              </span>
              <label className="flex items-center gap-1.5 text-[11px] font-semibold text-gray-700">
                <span>Target Margin %</span>
                <input
                  type="number"
                  min={0}
                  max={95}
                  step="1"
                  value={targetMarginText}
                  onChange={(e) => setTargetMarginText(e.target.value)}
                  aria-label="Target profit margin percentage"
                  className={`${INPUT} w-16 py-1 bg-white text-center font-bold tabular-nums`}
                />
              </label>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 text-xs">
              <div className="bg-white rounded-lg border border-gray-200 p-2">
                <div className="text-[10px] font-semibold text-gray-500">Normal Menu Total</div>
                <div className="text-sm font-bold text-gray-900 tabular-nums mt-0.5">
                  {formatAmount(metrics.regularTotal)}
                </div>
              </div>
              <div className="bg-white rounded-lg border border-gray-200 p-2">
                <div className="text-[10px] font-semibold text-gray-500">Ingredient Cost (COGS)</div>
                <div className="text-sm font-bold text-purple-900 tabular-nums mt-0.5">
                  {formatAmount(metrics.ingredientCost)}
                </div>
              </div>
              <div className="bg-white rounded-lg border border-red-200 p-2">
                <div className="text-[10px] font-semibold text-red-700">Max Discount (Break-Even)</div>
                <div className="text-sm font-bold text-red-700 tabular-nums mt-0.5">
                  {formatAmount(metrics.maxBreakEvenDiscountRs)}{' '}
                  <span className="text-[10px] font-semibold">({metrics.maxBreakEvenDiscountPercent}%)</span>
                </div>
                <div className="text-[10px] text-gray-500 tabular-nums">
                  Floor: {formatAmount(metrics.ingredientCost)}
                </div>
              </div>
              <div className="bg-white rounded-lg border border-emerald-200 p-2">
                <div className="text-[10px] font-semibold text-emerald-800">
                  Safe Max ({metrics.targetMarginPercent}% margin)
                </div>
                <div className="text-sm font-bold text-emerald-800 tabular-nums mt-0.5">
                  {formatAmount(metrics.maxTargetDiscountRs)}{' '}
                  <span className="text-[10px] font-semibold">({metrics.maxTargetDiscountPercent}%)</span>
                </div>
                <div className="text-[10px] text-gray-500 tabular-nums">
                  Min price: {formatAmount(metrics.targetMinPrice)}
                </div>
              </div>
            </div>

            {metrics.missingRecipeNames.length > 0 && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg bg-amber-50 border border-amber-300 px-2.5 py-2 text-[11px] text-amber-900"
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" aria-hidden />
                <span>
                  No recipe configured yet for:{' '}
                  <strong>{metrics.missingRecipeNames.join(', ')}</strong>. Their ingredient cost counts as Rs 0 until ingredients are added.
                </span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <div>
                <label className="block text-[10px] font-bold text-gray-700 mb-1">
                  Deal Selling Price (Rs)
                </label>
                <input
                  type="number"
                  min={0}
                  step="1"
                  value={dealPriceText}
                  onChange={(e) => handleDealPriceInput(e.target.value)}
                  placeholder={metrics.regularTotal > 0 ? String(metrics.regularTotal) : '0'}
                  aria-label="Deal selling price in rupees"
                  className={`${INPUT} w-full bg-white font-bold text-purple-900 tabular-nums`}
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold text-gray-700 mb-1">
                  Discount Amount (Rs)
                </label>
                <input
                  type="number"
                  min={0}
                  step="1"
                  value={discountRsText}
                  onChange={(e) => handleDiscountRsInput(e.target.value)}
                  placeholder="0"
                  aria-label="Deal discount amount in rupees"
                  className={`${INPUT} w-full bg-white font-semibold tabular-nums`}
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold text-gray-700 mb-1">
                  Discount (%)
                </label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step="0.5"
                  value={discountPctText}
                  onChange={(e) => handleDiscountPctInput(e.target.value)}
                  placeholder="0"
                  aria-label="Deal discount percentage"
                  className={`${INPUT} w-full bg-white font-semibold tabular-nums`}
                />
              </div>
            </div>

            {components.length > 0 && parsedDealPrice > 0 && (
              <div
                className={`rounded-lg border px-3 py-2 text-xs flex flex-col gap-1 ${
                  metrics.status === 'loss'
                    ? 'bg-red-50 border-red-300 text-red-900'
                    : metrics.status === 'low_margin'
                      ? 'bg-amber-50 border-amber-300 text-amber-900'
                      : 'bg-emerald-50 border-emerald-200 text-emerald-900'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 tabular-nums font-bold">
                  <span>
                    Customer Saves: {formatAmount(metrics.savingsRs)} ({metrics.savingsPercent}% off)
                  </span>
                  <span>
                    Net Profit / Deal: {formatAmount(metrics.netProfit)} ({metrics.marginPercent}% margin)
                  </span>
                </div>
                <div className="text-[11px] flex items-center gap-1.5">
                  {metrics.status === 'loss' ? (
                    <>
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden />
                      <span>
                        Selling at {formatAmount(parsedDealPrice)} is at or below ingredient cost ({formatAmount(metrics.ingredientCost)}) — you will lose money on every deal.
                      </span>
                    </>
                  ) : metrics.status === 'low_margin' ? (
                    <>
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden />
                      <span>
                        Margin ({metrics.marginPercent}%) is below your {metrics.targetMarginPercent}% target (safe price: {formatAmount(metrics.targetMinPrice)}+).
                      </span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden />
                      <span>Healthy profit margin above target.</span>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSaveDeal()}
              className="bg-purple-600 hover:bg-purple-700 disabled:opacity-50 text-white text-xs font-bold px-4 py-2 rounded-xl"
            >
              {saving ? 'Saving…' : editingDealId ? 'Save Deal Changes' : 'Save Deal to Menu'}
            </button>
          </div>
        </div>
      )}

      {/* Saved Deals Summary List */}
      {savedDeals.length > 0 && (
        <ul className="space-y-1.5">
          {savedDeals.map((deal) => {
            const dealMetrics = computeDealMetrics(
              deal.dealItems || [],
              menuById,
              recipes,
              inventoryById,
              Number(deal.price) || 0,
              parsedTargetMargin,
            );
            const isConfirming = confirmDeleteId === deal.id;
            const vis = resolveWebsiteVisibility(deal, categoriesById);
            return (
              <li
                key={deal.id}
                className="bg-white rounded-xl border border-purple-200 px-3 py-2 flex items-center justify-between gap-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-xs font-bold text-gray-900 truncate">{deal.name}</span>
                    <span className="px-1.5 py-0.5 rounded-full bg-purple-100 text-purple-900 text-[9px] font-black uppercase">
                      Deal
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded-full text-[9px] font-bold ${
                        vis.visible ? 'bg-emerald-100 text-emerald-800' : 'bg-gray-100 text-gray-700'
                      }`}
                    >
                      {vis.visible ? 'Website ON' : 'POS Only'}
                    </span>
                    {vis.isOverridden && (
                      <span className="px-1.5 py-0.5 rounded-full bg-sky-100 text-sky-900 text-[9px] font-bold">
                        Web Cat: {vis.effectiveCategoryName}
                      </span>
                    )}
                    <span
                      className={`px-1.5 py-0.5 rounded-full text-[9px] font-bold tabular-nums ${
                        dealMetrics.status === 'loss'
                          ? 'bg-red-100 text-red-800'
                          : dealMetrics.status === 'low_margin'
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-emerald-100 text-emerald-800'
                      }`}
                    >
                      Profit {formatAmount(dealMetrics.netProfit)} ({dealMetrics.marginPercent}%)
                    </span>
                  </div>
                  <p className="text-[10px] text-gray-600 tabular-nums mt-0.5">
                    {formatAmount(deal.price)}
                    {dealMetrics.regularTotal > deal.price
                      ? ` (Reg ${formatAmount(dealMetrics.regularTotal)} · Save ${formatAmount(dealMetrics.savingsRs)})`
                      : ''}
                    {' · '}
                    {formatDealSummary(deal.dealItems) || 'No items'}
                  </p>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {isConfirming ? (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeleteId(null);
                          onDeleteDeal(deal);
                        }}
                        className="bg-red-600 hover:bg-red-700 text-white text-[10px] font-bold px-2 py-1.5 rounded-lg"
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="bg-white border border-gray-200 text-gray-700 text-[10px] font-bold px-2 py-1.5 rounded-lg hover:bg-gray-50"
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => loadDealForEdit(deal)}
                        aria-label={`Edit deal ${deal.name}`}
                        className="bg-amber-50 hover:bg-amber-100 text-amber-700 px-2 py-1.5 rounded-lg"
                      >
                        <Pencil className="w-3.5 h-3.5" aria-hidden />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(deal.id)}
                        aria-label={`Delete deal ${deal.name}`}
                        className="bg-red-50 hover:bg-red-100 text-red-600 px-2 py-1.5 rounded-lg"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden />
                      </button>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
