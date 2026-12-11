import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Cloud,
  CopyPlus,
  Download,
  Eye,
  EyeOff,
  Globe,
  ImagePlus,
  Layers,
  Pencil,
  Plus,
  Search,
  Trash2,
  Unlink,
  Upload,
  X,
} from 'lucide-react';
import { db } from '../lib/db';
import { useLive } from '../lib/useLive';
import { formatAmount } from '../lib/format';
import {
  compressImageFile,
  deleteCategory,
  deleteMenuItem,
  saveCategory,
  saveMenuItem,
  saveVariantGroup,
  setMenuItemWebsiteVisibility,
  unbindVariantGroup,
  updateCategoryChannel,
  usedInSales,
} from '../lib/menu';
import type { RecipeDraft, VariantDraftRow } from '../lib/menu';
import {
  CATEGORY_CHANNELS,
  getCategoryChannel,
  isPosCategory,
  isWebsiteCategory,
  resolveWebsiteVisibility,
} from '../lib/websiteCatalog';
import { buildMenuCards, createDefaultVariantRows, formatVariantDishName, formatVariantPriceRange } from '../lib/variants';
import type { MenuVariantGroup } from '../lib/variants';
import { buildRecipeSourceOptions, mergeImportedRecipes } from '../lib/recipeImport';
import { collectBackup, importBackup } from '../lib/backup';
import { downloadJson } from '../lib/export';
import { Modal } from './Modal';
import { CloudSetupModal } from './CloudSetupModal';
import { StaffAccountsSection } from './StaffAccountsSection';
import { LoyaltyRewardsSection } from './LoyaltyRewardsSection';
import { DishModifierEditor, ModifierLibrarySection } from './ModifierGroupsSection';
import { RecipeImportModal } from './RecipeImportModal';
import { BindExistingItemsSection, MultiVariantDishFields, RecipeRows } from './VariantGroupEditor';
import { DealMakerSection } from './DealMakerSection';
import type { DealMakerHandle } from './DealMakerSection';
import { readSession } from '../lib/auth';
import { hasOwnerPin, isValidPin, setOwnerPin } from '../lib/ownerPin';
import { logAudit } from '../lib/audit';
import type { Category, CategoryChannel, MenuItem, ModifierGroup, Recipe } from '../lib/db/types';

const INPUT = 'p-2.5 text-xs ring-1 ring-gray-200 rounded-xl bg-gray-50/50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-purple-500 shadow-inner min-w-0';
const PRIMARY = 'bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold px-3 py-2.5 rounded-xl';
const DANGER = 'bg-red-50 hover:bg-red-100 text-red-600 px-2 py-1.5 rounded-lg';

interface Draft {
  name: string;
  price: string;
  categoryId: string;
  imageUrl: string;
  soldByWeight: boolean;
  showOnWebsite: boolean;
  websiteCategoryId: string;
}

const BLANK: Draft = {
  name: '',
  price: '',
  categoryId: '',
  imageUrl: '',
  soldByWeight: false,
  showOnWebsite: true,
  websiteCategoryId: '',
};

export function AdminSettingsModal({ username, notify, onClose }: {
  username: string;
  notify: (message: string) => void;
  onClose: () => void;
}) {
  const categories = useLive(() => db.categories.toArray(), []) ?? [];
  const menu = useLive(() => db.menu.toArray(), []) ?? [];
  const recipes = useLive(() => db.recipes.toArray(), []) ?? [];
  const inventory = useLive(() => db.inventory.toArray(), []) ?? [];

  const [newCategory, setNewCategory] = useState('');
  const [newCategoryChannel, setNewCategoryChannel] = useState<CategoryChannel>('BOTH');
  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState<Draft>(BLANK);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const dealMakerRef = useRef<DealMakerHandle>(null);
  const [hasVariants, setHasVariants] = useState(false);
  const [variantRows, setVariantRows] = useState<VariantDraftRow[]>([]);
  const [confirmUnbindGroupId, setConfirmUnbindGroupId] = useState<string | null>(null);
  const [recipeRows, setRecipeRows] = useState<RecipeDraft[]>([]);
  const [dishModifierGroups, setDishModifierGroups] = useState<ModifierGroup[]>([]);
  const [importReport, setImportReport] = useState<string[] | null>(null);
  const [showCloudSetup, setShowCloudSetup] = useState(false);
  const [importTarget, setImportTarget] = useState<
    { kind: 'single' } | { kind: 'variant'; index: number } | null
  >(null);
  const [compressingImage, setCompressingImage] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);

  async function handleDishImageFile(file: File | undefined) {
    if (!file) return;
    setCompressingImage(true);
    try {
      const compressed = await compressImageFile(file);
      setDraft((d) => ({ ...d, imageUrl: compressed }));
      if (hasVariants) {
        setVariantRows((rows) =>
          rows.map((row) => (row.imageUrl?.trim() ? row : { ...row, imageUrl: compressed })),
        );
      }
      const approxKb = Math.max(1, Math.round((compressed.length * 0.75) / 1024));
      notify(`Photo compressed (~${approxKb} KB) and ready for "${draft.name.trim() || 'dish'}".`);
    } catch (err) {
      notify((err as Error).message || 'Could not process that image.');
    } finally {
      setCompressingImage(false);
      if (imageInput.current) imageInput.current.value = '';
    }
  }

  const categoryName = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of categories) map.set(c.id, c.name);
    return map;
  }, [categories]);

  const menuCards = useMemo(() => {
    const query = search.trim();
    return [...buildMenuCards(menu, query)].sort((a, b) => {
      const aName = a.kind === 'group' ? a.name : a.item.name;
      const bName = b.kind === 'group' ? b.name : b.item.name;
      return aName.localeCompare(bName);
    });
  }, [menu, search]);

  const recipesByItem = useMemo(() => {
    const map = new Map<string, Recipe[]>();
    for (const r of recipes) map.set(r.menuItemId, [...(map.get(r.menuItemId) || []), r]);
    return map;
  }, [recipes]);

  function resetForm() {
    setDraft(BLANK);
    setEditingId(null);
    setEditingGroupId(null);
    setHasVariants(false);
    setVariantRows([]);
    setRecipeRows([]);
    setDishModifierGroups([]);
  }

  function toggleVariantsMode(enabled: boolean) {
    if (!enabled && editingGroupId) return;
    setHasVariants(enabled);
    if (enabled) {
      setDraft((d) => ({ ...d, soldByWeight: false }));
      if (variantRows.length < 2) {
        const starter = createDefaultVariantRows();
        if (draft.price.trim() || recipeRows.length > 0) {
          starter[0] = {
            ...starter[0],
            price: draft.price,
            recipes: recipeRows.map((r) => ({ ...r })),
          };
        }
        setVariantRows(starter);
      }
    }
  }

  const categoriesById = new Map<string, Category>(categories.map((c) => [c.id, c]));
  const posCategories = categories.filter((c) => isPosCategory(c) || c.id === draft.categoryId);
  const websiteCategories = categories.filter(
    (c) => isWebsiteCategory(c) || c.id === draft.websiteCategoryId,
  );

  function startEdit(item: MenuItem) {
    setEditingId(item.id);
    setEditingGroupId(null);
    setHasVariants(false);
    setVariantRows([]);
    setDraft({
      name: item.name,
      price: String(item.price ?? ''),
      categoryId: item.categoryId || posCategories[0]?.id || categories[0]?.id || '',
      imageUrl: item.imageUrl || '',
      soldByWeight: Boolean(item.soldByWeight),
      showOnWebsite: item.showOnWebsite !== false,
      websiteCategoryId: item.websiteCategoryId || '',
    });
    setRecipeRows((recipesByItem.get(item.id) || []).map((r) => ({ inventoryId: r.inventoryId, qtyRequired: String(r.qtyRequired) })));
    setDishModifierGroups(item.modifierGroups ? item.modifierGroups.map((g) => ({ ...g, options: [...(g.options || [])] })) : []);
  }

  function startEditGroup(group: MenuVariantGroup) {
    setEditingId(null);
    setEditingGroupId(group.groupId);
    setHasVariants(true);
    const groupWebCat = group.variants.find((v) => v.websiteCategoryId)?.websiteCategoryId || '';
    const groupAnyVisible = group.variants.some((v) => v.showOnWebsite !== false);
    const trimmedPhotos = group.variants.map((v) => v.imageUrl?.trim() || '');
    const uniqueNonEmpty = [...new Set(trimmedPhotos.filter(Boolean))];
    const sharedPhoto =
      uniqueNonEmpty.length === 1 && trimmedPhotos.every((p) => p === uniqueNonEmpty[0])
        ? uniqueNonEmpty[0]
        : '';
    setDraft({
      name: group.name,
      price: '',
      categoryId: group.categoryId || posCategories[0]?.id || categories[0]?.id || '',
      imageUrl: sharedPhoto,
      soldByWeight: false,
      showOnWebsite: groupAnyVisible,
      websiteCategoryId: groupWebCat,
    });
    const sharedSource = group.variants.find((v) => !v.useCustomModifiers);
    setDishModifierGroups(
      sharedSource?.modifierGroups
        ? sharedSource.modifierGroups.map((g) => ({ ...g, options: [...(g.options || [])] }))
        : [],
    );
    setRecipeRows([]);
    setVariantRows(
      group.variants.map((v) => {
        const label = v.variantLabel || v.name;
        const expectedAuto = formatVariantDishName(group.name, label);
        const customName = v.name !== expectedAuto ? v.name : undefined;
        return {
          id: v.id,
          label,
          customName,
          price: String(v.price ?? ''),
          imageUrl: v.imageUrl || '',
          showOnWebsite: v.showOnWebsite !== false,
          recipes: (recipesByItem.get(v.id) || []).map((r) => ({
            inventoryId: r.inventoryId,
            qtyRequired: String(r.qtyRequired),
          })),
          useCustomModifiers: Boolean(v.useCustomModifiers),
          modifierGroups: v.modifierGroups
            ? v.modifierGroups.map((g) => ({ ...g, options: [...(g.options || [])] }))
            : [],
        };
      }),
    );
  }

  async function addCategory() {
    try {
      await saveCategory(newCategory, username, newCategoryChannel);
      setNewCategory('');
      setNewCategoryChannel('BOTH');
      notify('Category added.');
    } catch (err) {
      notify((err as Error).message);
    }
  }

  async function changeCategoryChannel(category: Category, channel: CategoryChannel) {
    await updateCategoryChannel(category.id, channel, username);
    const label = CATEGORY_CHANNELS.find((entry) => entry.value === channel)?.shortLabel || channel;
    notify(`"${category.name}" set to ${label}.`);
  }

  async function toggleWebsiteVisibility(itemIds: string[], label: string, nextVisible: boolean) {
    await setMenuItemWebsiteVisibility(itemIds, nextVisible, username);
    notify(nextVisible ? `"${label}" is now visible on the Website.` : `"${label}" hidden from the Website (POS only).`);
  }

  async function removeCategory(category: Category) {
    const affected = menu.filter((i) => i.categoryId === category.id).length;
    const warning = affected ? ` ${affected} item(s) will move to Uncategorized.` : '';
    if (!window.confirm(`Delete category "${category.name}"?${warning}`)) return;
    await deleteCategory(category.id, username);
    if (draft.categoryId === category.id) setDraft((d) => ({ ...d, categoryId: '' }));
    if (draft.websiteCategoryId === category.id) setDraft((d) => ({ ...d, websiteCategoryId: '' }));
    notify(`Category "${category.name}" deleted.`);
  }

  async function submit() {
    try {
      if (hasVariants) {
        await saveVariantGroup(
          {
            groupId: editingGroupId ?? undefined,
            groupName: draft.name,
            categoryId: draft.categoryId,
            imageUrl: draft.imageUrl,
            sharedModifierGroups: dishModifierGroups,
            showOnWebsite: draft.showOnWebsite,
            websiteCategoryId: draft.websiteCategoryId,
            variants: variantRows,
          },
          username,
        );
        notify(
          editingGroupId
            ? `${draft.name.trim()} variant card updated.`
            : `${draft.name.trim()} added with ${variantRows.length} variants.`,
        );
      } else {
        await saveMenuItem(
          { ...draft, modifierGroups: dishModifierGroups },
          recipeRows,
          username,
          editingId ?? undefined,
        );
        notify(editingId ? `${draft.name.trim()} updated.` : `${draft.name.trim()} added to the menu.`);
      }
      resetForm();
    } catch (err) {
      notify((err as Error).message);
    }
  }

  async function importFile(file: File | undefined) {
    if (!file) return;
    try {
      const summary = await importBackup(await file.text(), username);
      const counts = Object.entries(summary.counts).map(([table, count]) => `${table}: ${count}`);
      const notes = summary.staff
        .filter((member) => !/password kept/.test(member.note))
        .map((member) => `${member.username} (${member.role}) — ${member.note}`);
      setImportReport([
        `Imported ${counts.join(', ') || 'nothing — the file had no rows'}.`,
        ...(summary.skipped.length ? [`Ignored unknown table(s): ${summary.skipped.join(', ')}.`] : []),
        ...(notes.length ? ['Staff accounts that need attention:', ...notes] : []),
      ]);
      notify(`Backup imported from ${file.name}.`);
    } catch (err) {
      notify((err as Error).message);
    } finally {
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  async function handleUnbindGroup(group: MenuVariantGroup) {
    const count = await unbindVariantGroup(group.groupId, username);
    setConfirmUnbindGroupId(null);
    if (editingGroupId === group.groupId) resetForm();
    notify(`Unbound ${count} items from "${group.name}".`);
  }

  async function remove(item: MenuItem) {
    const sales = await usedInSales(item.id);
    const affectedDeals = item.isDeal
      ? []
      : menu.filter((m) => m.isDeal && m.dealItems?.some((c) => c.menuItemId === item.id));
    const warnings = [
      sales ? `It appears in ${sales} recorded sale(s).` : '',
      affectedDeals.length
        ? `Used in ${affectedDeals.length} deal(s): ${affectedDeals.map((d) => d.name).join(', ')} (stored snapshot recipes will stay safe).`
        : '',
    ]
      .filter(Boolean)
      .join('\n');
    const suffix = warnings ? `\n\n${warnings}` : '';
    if (!window.confirm(`Delete "${item.name}"${item.isDeal ? ' deal' : ' and its recipe'}?${suffix}`)) return;
    try {
      await deleteMenuItem(item.id, username, true);
      if (editingId === item.id) resetForm();
      dealMakerRef.current?.clearIfEditing(item.id);
      notify(`${item.name} deleted.`);
    } catch (err) {
      notify((err as Error).message);
    }
  }

  async function removeDealDirect(deal: MenuItem) {
    try {
      await deleteMenuItem(deal.id, username, true);
      dealMakerRef.current?.clearIfEditing(deal.id);
      notify(`${deal.name} deleted.`);
    } catch (err) {
      notify((err as Error).message);
    }
  }

  return (
    <>
      <Modal
        title="Admin Settings"
        onClose={onClose}
        wide
        closeDisabled={showCloudSetup || Boolean(importTarget)}
      >
        <div className="space-y-4">
        <section className="p-3 rounded-xl border border-indigo-200 bg-indigo-50/40 space-y-2">
          <SectionTitle>Cloud Setup & Data</SectionTitle>
          <p className="text-[11px] text-gray-600 leading-relaxed">
            Configure your Firebase project to enable multi-device sync and website orders.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setShowCloudSetup(true)}
              className="bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold px-3 py-2.5 rounded-xl flex items-center gap-1.5"
            >
              <Cloud className="w-3.5 h-3.5" aria-hidden /> Cloud Setup
            </button>
            <div className="h-8 w-px bg-indigo-200 mx-1" />
            <button
              type="button"
              onClick={() => fileInput.current?.click()}
              className="bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold px-3 py-2.5 rounded-xl flex items-center gap-1.5"
            >
              <Upload className="w-3.5 h-3.5" aria-hidden /> Import backup
            </button>
            <input
              ref={fileInput}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={(e) => importFile(e.target.files?.[0])}
            />
            <button
              type="button"
              onClick={async () => {
                downloadJson(`HungryBirds_Modern_Backup_${new Date().toISOString().slice(0, 10)}.json`, await collectBackup());
                notify('Full backup downloaded.');
              }}
              className="bg-white text-gray-700 text-xs font-bold px-3 py-2.5 rounded-xl ring-1 ring-gray-200 hover:bg-gray-50 flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" aria-hidden /> Backup this app
            </button>
          </div>
          {importReport && (
            <ul className="bg-white rounded-xl border border-indigo-100 p-2.5 text-[11px] text-gray-700 space-y-1">
              {importReport.map((line) => <li key={line}>{line}</li>)}
            </ul>
          )}
        </section>

        <section className="p-3 rounded-xl border border-gray-200 bg-white space-y-2">
          <SectionTitle>Food categories (POS &amp; Website channels)</SectionTitle>
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              value={newCategory}
              onChange={(e) => setNewCategory(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && addCategory()}
              placeholder="New category name"
              aria-label="New category name"
              className={`${INPUT} flex-1 min-w-[150px]`}
            />
            <select
              value={newCategoryChannel}
              onChange={(e) => setNewCategoryChannel(e.target.value as CategoryChannel)}
              aria-label="New category channel"
              className={INPUT}
            >
              {CATEGORY_CHANNELS.map((ch) => (
                <option key={ch.value} value={ch.value}>
                  {ch.label}
                </option>
              ))}
            </select>
            <button type="button" onClick={addCategory} className={`${PRIMARY} flex items-center gap-1`}>
              <Plus className="w-3.5 h-3.5" aria-hidden /> Add
            </button>
          </div>
          {categories.length === 0 ? (
            <p className="text-[11px] text-gray-400 py-1">No categories yet — add one before creating dishes.</p>
          ) : (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {categories.map((category) => {
                const channel = getCategoryChannel(category);
                const pillTone =
                  channel === 'POS_ONLY'
                    ? 'bg-amber-50 text-amber-900 border border-amber-200'
                    : channel === 'WEBSITE_ONLY'
                      ? 'bg-emerald-50 text-emerald-900 border border-emerald-200'
                      : 'bg-purple-100 text-purple-900';
                return (
                  <span key={category.id} className={`inline-flex items-center gap-1.5 pl-2.5 pr-2 py-1 rounded-full text-[11px] font-bold ${pillTone}`}>
                    <span>{category.name}</span>
                    <select
                      value={channel}
                      onChange={(e) => void changeCategoryChannel(category, e.target.value as CategoryChannel)}
                      aria-label={`Channel for ${category.name}`}
                      className="text-[10px] font-semibold bg-white/90 border border-black/10 rounded-full px-1.5 py-0.5 text-gray-800 focus:outline-none focus:ring-1 focus:ring-purple-500"
                    >
                      {CATEGORY_CHANNELS.map((ch) => (
                        <option key={ch.value} value={ch.value}>
                          {ch.shortLabel}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => removeCategory(category)}
                      aria-label={`Delete category ${category.name}`}
                      className="text-red-600 hover:text-red-800"
                    >
                      <X className="w-3 h-3" aria-hidden />
                    </button>
                  </span>
                );
              })}
            </div>
          )}
        </section>

        <section className="p-3 rounded-xl border border-gray-200 bg-white space-y-2">
          <div className="flex items-center justify-between">
            <SectionTitle>
              {editingGroupId
                ? `Editing variant card "${draft.name}"`
                : editingId
                  ? `Editing "${draft.name}"`
                  : 'Add a menu item'}
            </SectionTitle>
            {(editingId || editingGroupId) && (
              <button type="button" onClick={resetForm} className="text-[10px] font-bold text-gray-500 hover:text-purple-700">
                Cancel edit
              </button>
            )}
          </div>

          <div className={`grid grid-cols-1 ${hasVariants ? 'sm:grid-cols-2' : 'sm:grid-cols-3'} gap-2`}>
            <input
              type="text"
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              placeholder={hasVariants ? 'Card name (e.g. Tikka Pizza)' : 'Dish name'}
              aria-label="Dish name"
              className={INPUT}
            />
            {!hasVariants && (
              <input
                type="number"
                min={0}
                step="0.01"
                value={draft.price}
                onChange={(e) => setDraft({ ...draft, price: e.target.value })}
                placeholder={draft.soldByWeight ? 'Rate per kg (Rs)' : 'Price (Rs)'}
                aria-label="Dish price"
                className={`${INPUT} font-bold text-purple-800`}
              />
            )}
            <select
              value={draft.categoryId}
              onChange={(e) => setDraft({ ...draft, categoryId: e.target.value })}
              aria-label="Dish category"
              className={INPUT}
            >
              <option value="">Select POS category...</option>
              {posCategories.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>

          <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-2.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex items-center gap-2 text-xs font-bold text-gray-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.showOnWebsite}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setDraft({ ...draft, showOnWebsite: checked });
                    if (checked && hasVariants && variantRows.every((v) => v.showOnWebsite === false)) {
                      setVariantRows((rows) => rows.map((v) => ({ ...v, showOnWebsite: true })));
                    }
                  }}
                  aria-label="Show dish on website"
                  className="rounded accent-emerald-600 w-4 h-4"
                />
                <Globe className="w-3.5 h-3.5 text-emerald-700" aria-hidden />
                <span>Show on Website</span>
              </label>
              <select
                value={draft.websiteCategoryId}
                onChange={(e) => setDraft({ ...draft, websiteCategoryId: e.target.value })}
                aria-label="Website category"
                className={`${INPUT} sm:min-w-[220px]`}
              >
                <option value="">Website Category: Same as POS category</option>
                {websiteCategories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {getCategoryChannel(c) === 'WEBSITE_ONLY' ? ' (Website Only)' : ''}
                  </option>
                ))}
              </select>
            </div>
            {draft.showOnWebsite &&
              !draft.websiteCategoryId &&
              getCategoryChannel(categoriesById.get(draft.categoryId)) === 'POS_ONLY' && (
                <p className="text-[11px] font-medium text-amber-800">
                  Selected POS category is POS Only — choose a Website Category above to publish this dish online.
                </p>
              )}
          </div>

          <label className="flex items-start gap-2.5 p-2.5 rounded-xl border border-indigo-200 bg-indigo-50/40 cursor-pointer">
            <input
              type="checkbox"
              checked={hasVariants}
              disabled={Boolean(editingGroupId)}
              onChange={(e) => toggleVariantsMode(e.target.checked)}
              className="mt-0.5 rounded accent-indigo-600 w-4 h-4 shrink-0 disabled:opacity-60"
            />
            <span className="text-xs leading-snug">
              <strong className="text-gray-800">Multiple variants / sizes (2+ options in 1 card)</strong>
              <span className="block text-[11px] text-gray-500">
                {editingGroupId
                  ? 'Editing a bound card — use Unbind in the menu list below to split variants back into standalone dishes.'
                  : 'Group Small, Medium, Large, XL into one POS card with separate prices and separate recipes per size.'}
              </span>
            </span>
          </label>

          {!hasVariants && (
            <label className="flex items-start gap-2.5 p-2.5 rounded-xl border border-purple-200 bg-purple-50/40 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.soldByWeight}
                onChange={(e) => setDraft({ ...draft, soldByWeight: e.target.checked })}
                className="mt-0.5 rounded accent-purple-600 w-4 h-4 shrink-0"
              />
              <span className="text-xs leading-snug">
                <strong className="text-gray-800">Sold by weight (per kg)</strong>
                <span className="block text-[11px] text-gray-500">
                  Cashier enters weight in kg or g (e.g. Grilled Fish 2.4 kg × Rs 1,800/kg = Rs 4,320).
                </span>
              </span>
            </label>
          )}

          {hasVariants && (
            <p className="text-[11px] font-medium text-purple-900">
              Default / Bulk Photo (optional) — Each variant keeps its own photo on the Website. Uploading here fills only variants without a photo.
            </p>
          )}
          <div className="flex flex-col sm:flex-row gap-2">
            <button
              type="button"
              onClick={() => imageInput.current?.click()}
              disabled={compressingImage}
              className="bg-purple-50 hover:bg-purple-100 text-purple-800 border border-purple-200 text-xs font-bold px-3 py-2.5 rounded-xl flex items-center justify-center gap-1.5 shrink-0 disabled:opacity-50"
            >
              <ImagePlus className="w-3.5 h-3.5" aria-hidden />
              {compressingImage ? 'Compressing…' : draft.imageUrl ? 'Change Photo' : 'Upload Photo'}
            </button>
            <input
              ref={imageInput}
              type="file"
              accept="image/*"
              className="hidden"
              aria-label="Upload dish photo from device"
              onChange={(e) => void handleDishImageFile(e.target.files?.[0])}
            />
            <input
              type="url"
              value={draft.imageUrl.startsWith('data:image/') ? '' : draft.imageUrl}
              onChange={(e) => setDraft({ ...draft, imageUrl: e.target.value })}
              placeholder={
                draft.imageUrl.startsWith('data:image/')
                  ? 'Compressed local photo attached (paste a web URL to replace)'
                  : 'Or paste an image URL (optional)'
              }
              aria-label="Dish image URL"
              className={`${INPUT} flex-1`}
            />
          </div>

          {draft.imageUrl && (
            <div className="flex flex-wrap items-center gap-2.5 p-2 rounded-xl bg-purple-50/60 border border-purple-200">
              <img
                src={draft.imageUrl}
                alt="Dish preview"
                className="w-12 h-12 rounded-lg object-cover border border-purple-200 shrink-0 bg-white"
              />
              <div className="min-w-0 flex-1">
                <p className="text-xs font-bold text-purple-900 truncate">
                  {draft.imageUrl.startsWith('data:image/')
                    ? `Compressed local photo (~${Math.max(1, Math.round((draft.imageUrl.length * 0.75) / 1024))} KB)`
                    : 'External image URL'}
                </p>
                <p className="text-[10px] text-purple-700 truncate">
                  Shown in place of the Menu card placeholder
                </p>
              </div>
              {hasVariants && (
                <button
                  type="button"
                  onClick={() => {
                    const photo = draft.imageUrl.trim();
                    if (!photo) return;
                    setVariantRows((rows) => rows.map((row) => ({ ...row, imageUrl: photo })));
                    notify('Default photo applied to all variants.');
                  }}
                  className="text-[10px] font-bold text-purple-800 bg-white border border-purple-200 hover:bg-purple-100 px-2.5 py-1.5 rounded-lg shrink-0"
                >
                  Apply to all variants
                </button>
              )}
              <button
                type="button"
                onClick={() => setDraft((d) => ({ ...d, imageUrl: '' }))}
                className="text-[10px] font-bold text-red-600 hover:bg-red-100 px-2.5 py-1.5 rounded-lg shrink-0"
              >
                Remove photo
              </button>
            </div>
          )}

          {hasVariants ? (
            <MultiVariantDishFields
              groupName={draft.name}
              variants={variantRows}
              inventory={inventory}
              groupShowOnWebsite={draft.showOnWebsite}
              defaultImageUrl={draft.imageUrl}
              notify={notify}
              onChange={setVariantRows}
              onRequestImport={(variantIndex) => setImportTarget({ kind: 'variant', index: variantIndex })}
            />
          ) : (
            <div className="border-t border-gray-100 pt-2 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[10px] font-black uppercase tracking-wider text-gray-700">
                  {draft.soldByWeight ? 'Ingredient deductions (per 1 kg sold)' : 'Ingredient deductions'}
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setImportTarget({ kind: 'single' })}
                    className="text-[10px] font-black text-purple-800 bg-purple-50 border border-purple-200 px-2 py-1 rounded-lg hover:bg-purple-100 flex items-center gap-1"
                  >
                    <CopyPlus className="w-3 h-3" aria-hidden /> Import from dishes
                  </button>
                  <button
                    type="button"
                    onClick={() => setRecipeRows((rows) => [...rows, { inventoryId: '', qtyRequired: '' }])}
                    className="text-[10px] font-black text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-1 rounded-lg hover:bg-indigo-100"
                  >
                    + Add ingredient
                  </button>
                </div>
              </div>
              <RecipeRows rows={recipeRows} inventory={inventory} onChange={setRecipeRows} />
            </div>
          )}

          <DishModifierEditor
            groups={dishModifierGroups}
            onChange={setDishModifierGroups}
            label={
              hasVariants
                ? 'Shared dish extras (inherited by all variants unless overridden)'
                : 'Dish-specific modifiers (optional)'
            }
          />

          <div className="flex justify-end pt-1">
            <button type="button" onClick={submit} className={PRIMARY}>
              {editingGroupId
                ? 'Save Variant Card'
                : editingId
                  ? 'Save Changes'
                  : hasVariants
                    ? 'Add Variant Card'
                    : 'Add to Menu'}
            </button>
          </div>
        </section>

        <BindExistingItemsSection
          menu={menu}
          categories={categories}
          recipesByItem={recipesByItem}
          username={username}
          notify={notify}
        />

        <DealMakerSection
          menu={menu}
          categories={categories}
          recipes={recipes}
          inventory={inventory}
          username={username}
          notify={notify}
          actionRef={dealMakerRef}
          onDeleteDeal={(deal) => void removeDealDirect(deal)}
        />

        <ModifierLibrarySection username={username} notify={notify} />

        {readSession()?.role === 'OWNER' && <OwnerPinSection username={username} notify={notify} />}

        {readSession()?.role === 'OWNER' && <StaffAccountsSection username={username} notify={notify} />}

        {readSession()?.role === 'OWNER' && (
          <section className="p-3 rounded-xl border border-gray-200 bg-white">
            <LoyaltyRewardsSection username={username} notify={notify} />
          </section>
        )}

        <section className="space-y-2">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" aria-hidden />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search the menu..."
              aria-label="Search menu"
              className="w-full pl-10 pr-4 py-2.5 text-sm ring-1 ring-gray-200 rounded-2xl bg-white focus:outline-none focus:ring-2 focus:ring-purple-500 shadow-inner"
            />
          </div>

          {menuCards.length === 0 ? (
            <p className="text-gray-400 text-xs text-center py-6">
              {menu.length === 0 ? 'No dishes yet. Add the first one above.' : 'No dishes match that search.'}
            </p>
          ) : (
            <ul className="space-y-1.5 max-h-[40vh] overflow-y-auto custom-scrollbar pr-1">
              {menuCards.map((entry) => {
                if (entry.kind === 'group') {
                  const isConfirmingUnbind = confirmUnbindGroupId === entry.groupId;
                  const visList = entry.variants.map((v) => resolveWebsiteVisibility(v, categoriesById));
                  const visibleCount = visList.filter((v) => v.visible).length;
                  const anyVisible = visibleCount > 0;
                  const overriddenVis = visList.find((v) => v.isOverridden);
                  return (
                    <li
                      key={entry.groupId}
                      className="p-2.5 bg-indigo-50/30 rounded-xl border border-indigo-200 space-y-2"
                    >
                      <div className="flex items-center gap-2">
                        {entry.imageUrl ? (
                          <img src={entry.imageUrl} alt="" className="w-10 h-10 rounded-lg object-cover border border-indigo-200 shrink-0" />
                        ) : (
                          <div className="w-10 h-10 rounded-lg bg-indigo-100 text-indigo-600 text-[9px] font-bold flex items-center justify-center shrink-0">
                            VAR
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-bold text-gray-800 truncate flex items-center gap-1.5 flex-wrap">
                            <span className="truncate">{entry.name}</span>
                            <span className="inline-flex items-center gap-0.5 text-[9px] font-bold uppercase bg-indigo-100 text-indigo-800 px-1.5 py-0.5 rounded-full shrink-0">
                              <Layers className="w-2.5 h-2.5" aria-hidden /> {entry.variants.length} variants
                            </span>
                            <span
                              className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full shrink-0 ${
                                anyVisible ? 'bg-emerald-100 text-emerald-800' : 'bg-gray-100 text-gray-700'
                              }`}
                            >
                              {visibleCount === entry.variants.length
                                ? 'Website'
                                : anyVisible
                                  ? `Web ${visibleCount}/${entry.variants.length}`
                                  : 'POS Only'}
                            </span>
                            {overriddenVis && (
                              <span className="text-[9px] font-bold bg-sky-100 text-sky-900 px-1.5 py-0.5 rounded-full shrink-0">
                                Web Cat: {overriddenVis.effectiveCategoryName}
                              </span>
                            )}
                          </p>
                          <p className="text-[10px] text-gray-600 tabular-nums">
                            {formatVariantPriceRange(entry.minPrice, entry.maxPrice, formatAmount)}
                            {' · '}
                            {categoryName.get(entry.categoryId) || 'Uncategorized'}
                          </p>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {isConfirmingUnbind ? (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleUnbindGroup(entry)}
                                className="bg-red-600 hover:bg-red-700 text-white text-[10px] font-bold px-2 py-1.5 rounded-lg"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmUnbindGroupId(null)}
                                className="bg-white border border-gray-200 text-gray-700 text-[10px] font-bold px-2 py-1.5 rounded-lg hover:bg-gray-50"
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  void toggleWebsiteVisibility(
                                    entry.variants.map((v) => v.id),
                                    entry.name,
                                    !anyVisible,
                                  )
                                }
                                aria-label={
                                  anyVisible ? `Hide ${entry.name} on website` : `Show ${entry.name} on website`
                                }
                                title={anyVisible ? 'Hide from website' : 'Show on website'}
                                className={`px-2 py-1.5 rounded-lg border ${
                                  anyVisible
                                    ? 'bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border-emerald-200'
                                    : 'bg-gray-50 hover:bg-gray-100 text-gray-600 border-gray-200'
                                }`}
                              >
                                {anyVisible ? <Eye className="w-3.5 h-3.5" aria-hidden /> : <EyeOff className="w-3.5 h-3.5" aria-hidden />}
                              </button>
                              <button
                                type="button"
                                onClick={() => startEditGroup(entry)}
                                aria-label={`Edit variant card ${entry.name}`}
                                className="bg-amber-50 hover:bg-amber-100 text-amber-700 px-2 py-1.5 rounded-lg"
                              >
                                <Pencil className="w-3.5 h-3.5" aria-hidden />
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmUnbindGroupId(entry.groupId)}
                                aria-label={`Unbind variant card ${entry.name}`}
                                title="Unbind variants into separate items"
                                className="bg-white border border-indigo-200 hover:bg-indigo-100 text-indigo-700 px-2 py-1.5 rounded-lg"
                              >
                                <Unlink className="w-3.5 h-3.5" aria-hidden />
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 pl-12">
                        {entry.variants.map((variant) => {
                          const lines = recipesByItem.get(variant.id) || [];
                          const vVis = resolveWebsiteVisibility(variant, categoriesById);
                          return (
                            <div
                              key={variant.id}
                              className="flex items-center justify-between gap-1.5 px-2 py-1 rounded-lg bg-white border border-indigo-100 text-[10px]"
                            >
                              <span className="flex items-center gap-1.5 min-w-0">
                                {variant.imageUrl ? (
                                  <img
                                    src={variant.imageUrl}
                                    alt=""
                                    className="w-5 h-5 rounded object-cover border border-indigo-100 shrink-0"
                                  />
                                ) : null}
                                <span className="font-semibold text-gray-800 truncate">
                                  {variant.variantLabel || variant.name}
                                  {!vVis.visible ? ' (POS Only)' : ''}
                                </span>
                              </span>
                              <span className="text-gray-500 shrink-0 tabular-nums">
                                {formatAmount(variant.price)} · {lines.length} ing.
                                {variant.useCustomModifiers ? ' · custom extras' : ''}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </li>
                  );
                }

                const item = entry.item;
                const lines = recipesByItem.get(item.id) || [];
                const vis = resolveWebsiteVisibility(item, categoriesById);
                return (
                  <li key={item.id} className="p-2.5 bg-white rounded-xl border border-gray-200 flex items-center gap-2">
                    {item.imageUrl ? (
                      <img src={item.imageUrl} alt="" className="w-10 h-10 rounded-lg object-cover border border-gray-200 shrink-0" />
                    ) : (
                      <div className="w-10 h-10 rounded-lg bg-purple-50 text-purple-400 text-[9px] font-bold flex items-center justify-center shrink-0">
                        MENU
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-bold text-gray-800 truncate flex items-center gap-1.5 flex-wrap">
                        <span className="truncate">{item.name}</span>
                        {item.isDeal && (
                          <span className="text-[9px] font-bold uppercase bg-purple-100 text-purple-900 px-1.5 py-0.5 rounded-full shrink-0">
                            Deal
                          </span>
                        )}
                        {item.soldByWeight && (
                          <span className="text-[9px] font-bold uppercase bg-amber-100 text-amber-900 px-1.5 py-0.5 rounded-full shrink-0">
                            Per kg
                          </span>
                        )}
                        <span
                          title={
                            vis.reason === 'pos_only_category'
                              ? 'Hidden because POS category is POS Only'
                              : vis.reason === 'item_hidden'
                                ? 'Hidden on Website'
                                : 'Visible on Website'
                          }
                          className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full shrink-0 ${
                            vis.visible ? 'bg-emerald-100 text-emerald-800' : 'bg-gray-100 text-gray-700'
                          }`}
                        >
                          {vis.visible ? 'Website' : 'POS Only'}
                        </span>
                        {vis.isOverridden && (
                          <span className="text-[9px] font-bold bg-sky-100 text-sky-900 px-1.5 py-0.5 rounded-full shrink-0">
                            Web Cat: {vis.effectiveCategoryName}
                          </span>
                        )}
                      </p>
                      <p className="text-[10px] text-gray-500">
                        {formatAmount(item.price)}{item.soldByWeight ? '/kg' : ''}
                        {' · '}
                        {categoryName.get(item.categoryId) || 'Uncategorized'}
                        {' · '}
                        {item.isDeal
                          ? `${item.dealItems?.length || 0} deal item${(item.dealItems?.length || 0) === 1 ? '' : 's'}${item.regularPrice && item.regularPrice > item.price ? ` · Save ${formatAmount(item.regularPrice - item.price)}` : ''}`
                          : `${lines.length} ingredient${lines.length === 1 ? '' : 's'}`}
                        {item.modifierGroups?.length
                          ? ` · ${item.modifierGroups.length} modifier group${item.modifierGroups.length === 1 ? '' : 's'}`
                          : ''}
                      </p>
                    </div>
                    <div className="flex gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => void toggleWebsiteVisibility([item.id], item.name, item.showOnWebsite === false)}
                        aria-label={
                          item.showOnWebsite === false ? `Show ${item.name} on website` : `Hide ${item.name} on website`
                        }
                        title={item.showOnWebsite === false ? 'Show on website' : 'Hide from website'}
                        className={`px-2 py-1.5 rounded-lg border ${
                          vis.visible
                            ? 'bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border-emerald-200'
                            : 'bg-gray-50 hover:bg-gray-100 text-gray-600 border-gray-200'
                        }`}
                      >
                        {item.showOnWebsite === false ? <EyeOff className="w-3.5 h-3.5" aria-hidden /> : <Eye className="w-3.5 h-3.5" aria-hidden />}
                      </button>
                      <button
                        type="button"
                        onClick={() => (item.isDeal ? dealMakerRef.current?.editDeal(item) : startEdit(item))}
                        aria-label={`Edit ${item.name}`}
                        className="bg-amber-50 hover:bg-amber-100 text-amber-700 px-2 py-1.5 rounded-lg"
                      >
                        <Pencil className="w-3.5 h-3.5" aria-hidden />
                      </button>
                      <button
                        type="button"
                        onClick={() => remove(item)}
                        aria-label={`Delete ${item.name}`}
                        className={DANGER}
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </Modal>
    {showCloudSetup && (
      <CloudSetupModal
        username={username}
        notify={notify}
        onClose={() => setShowCloudSetup(false)}
      />
    )}
    {importTarget && (() => {
      const isVariantTarget = importTarget.kind === 'variant';
      const variantRow = isVariantTarget ? variantRows[importTarget.index] : undefined;
      const targetLabel = isVariantTarget
        ? `${draft.name.trim() || 'Variant card'} — ${variantRow?.label.trim() || `Variant #${importTarget.index + 1}`}`
        : (draft.name.trim() || 'New dish');
      const existingRows = isVariantTarget ? (variantRow?.recipes ?? []) : recipeRows;
      const existingInventoryIds = existingRows
        .map((r) => r.inventoryId.trim())
        .filter(Boolean);
      const sources = buildRecipeSourceOptions({
        menu,
        recipes,
        categories,
        excludeMenuId: isVariantTarget ? variantRow?.id ?? null : editingId,
        siblingVariants: isVariantTarget
          ? variantRows.map((v, index) => ({
              index,
              id: v.id,
              label: v.label,
              recipes: v.recipes,
            }))
          : undefined,
        excludeSiblingIndex: isVariantTarget ? importTarget.index : null,
      });

      return (
        <RecipeImportModal
          targetLabel={targetLabel}
          sources={sources}
          inventory={inventory}
          existingInventoryIds={existingInventoryIds}
          onCancel={() => setImportTarget(null)}
          onImport={(staged, mode) => {
            if (isVariantTarget) {
              setVariantRows((rows) =>
                rows.map((row, idx) =>
                  idx === importTarget.index
                    ? { ...row, recipes: mergeImportedRecipes(row.recipes, staged, mode) }
                    : row,
                ),
              );
            } else {
              setRecipeRows((rows) => mergeImportedRecipes(rows, staged, mode));
            }
            setImportTarget(null);
            notify(
              `Imported ${staged.length} ingredient${staged.length === 1 ? '' : 's'} into ${targetLabel}.`,
            );
          }}
        />
      );
    })()}
    </>
  );
}

function OwnerPinSection({ username, notify }: { username: string; notify: (m: string) => void }) {
  const [pin, setPin] = useState('');
  const [configured, setConfigured] = useState(false);

  useEffect(() => {
    void hasOwnerPin().then(setConfigured);
  }, []);

  async function savePin() {
    const trimmed = pin.trim();
    if (!isValidPin(trimmed)) {
      notify('Owner PIN must be 4–8 digits.');
      return;
    }
    await setOwnerPin(trimmed);
    await logAudit('OWNER_PIN_UPDATED', 'Owner authorization PIN updated', username);
    setConfigured(true);
    setPin('');
    notify('Owner authorization PIN saved.');
  }

  return (
    <section className="p-3 rounded-xl border border-gray-200 bg-white space-y-2">
      <div className="flex items-center justify-between">
        <SectionTitle>Owner authorization PIN</SectionTitle>
        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${configured ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
          {configured ? 'Configured' : 'Not set'}
        </span>
      </div>
      <p className="text-[11px] text-gray-500">
        Required when a Manager voids, refunds, or edits a completed sale, and to unlock Live Stock.
      </p>
      <div className="flex gap-2">
        <input
          type="password"
          inputMode="numeric"
          value={pin}
          onChange={(e) => setPin(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void savePin()}
          placeholder={configured ? 'New PIN (4–8 digits)' : 'Create PIN (4–8 digits)'}
          aria-label="Owner authorization PIN"
          className={`${INPUT} flex-1`}
        />
        <button type="button" onClick={savePin} className={PRIMARY}>
          {configured ? 'Update PIN' : 'Set PIN'}
        </button>
      </div>
    </section>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <p className="text-[10px] font-black uppercase tracking-wider text-gray-700">{children}</p>;
}
