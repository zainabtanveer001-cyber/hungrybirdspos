import { useState } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, CopyPlus, ImagePlus, Layers, Plus, Trash2 } from 'lucide-react';
import { formatAmount } from '../lib/format';
import { bindExistingMenuItems, compressImageFile } from '../lib/menu';
import type { RecipeDraft, VariantDraftRow } from '../lib/menu';
import {
  VARIANT_PRESETS,
  formatVariantDishName,
  inferCommonGroupName,
  inferVariantLabel,
} from '../lib/variants';
import { DishModifierEditor } from './ModifierGroupsSection';
import type { Category, InventoryItem, MenuItem, Recipe } from '../lib/db/types';

const INPUT =
  'p-2.5 text-xs ring-1 ring-gray-200 rounded-xl bg-gray-50/50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-purple-500 shadow-inner min-w-0';
const DANGER = 'bg-red-50 hover:bg-red-100 text-red-600 px-2 py-1.5 rounded-lg';

export function RecipeRows({
  rows,
  inventory,
  onChange,
  emptyText = 'No ingredients — this dish will not deduct stock when sold.',
}: {
  rows: RecipeDraft[];
  inventory: InventoryItem[];
  onChange: (rows: RecipeDraft[]) => void;
  emptyText?: string;
}) {
  if (rows.length === 0) {
    return <p className="text-[10px] text-gray-400">{emptyText}</p>;
  }

  function update(index: number, patch: Partial<RecipeDraft>) {
    onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }

  return (
    <ul className="space-y-1.5">
      {rows.map((row, index) => (
        <li key={index} className="flex gap-1.5">
          <select
            value={row.inventoryId}
            onChange={(e) => update(index, { inventoryId: e.target.value })}
            aria-label={`Ingredient ${index + 1}`}
            className={`${INPUT} flex-1`}
          >
            <option value="">Select ingredient...</option>
            {inventory.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} ({item.unit})
              </option>
            ))}
          </select>
          <input
            type="number"
            min={0}
            step="any"
            value={row.qtyRequired}
            onChange={(e) => update(index, { qtyRequired: e.target.value })}
            placeholder="Qty"
            aria-label={`Ingredient ${index + 1} quantity`}
            className={`${INPUT} w-24`}
          />
          <button
            type="button"
            onClick={() => onChange(rows.filter((_, i) => i !== index))}
            aria-label={`Remove ingredient ${index + 1}`}
            className={DANGER}
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * Multi-variant sub-form allowing 2+ options (e.g. Small / Medium / Large / XL) with separate
 * prices, separate recipe ingredient lists, quick recipe copy, and optional per-variant modifiers.
 */
export function MultiVariantDishFields({
  groupName,
  variants,
  inventory,
  groupShowOnWebsite = true,
  defaultImageUrl = '',
  notify,
  onChange,
  onRequestImport,
}: {
  groupName: string;
  variants: VariantDraftRow[];
  inventory: InventoryItem[];
  groupShowOnWebsite?: boolean;
  defaultImageUrl?: string;
  notify?: (message: string) => void;
  onChange: (next: VariantDraftRow[]) => void;
  onRequestImport?: (variantIndex: number) => void;
}) {
  const [compressingIdx, setCompressingIdx] = useState<number | null>(null);

  function updateVariant(index: number, patch: Partial<VariantDraftRow>) {
    onChange(variants.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }

  async function handleVariantImageFile(index: number, file: File | undefined) {
    if (!file) return;
    setCompressingIdx(index);
    try {
      const compressed = await compressImageFile(file);
      updateVariant(index, { imageUrl: compressed });
      const approxKb = Math.max(1, Math.round((compressed.length * 0.75) / 1024));
      const label = variants[index]?.label.trim() || `Variant #${index + 1}`;
      notify?.(`Photo compressed (~${approxKb} KB) for "${label}".`);
    } catch (err) {
      notify?.(err instanceof Error ? err.message : 'Could not process that image.');
    } finally {
      setCompressingIdx(null);
    }
  }

  function moveVariant(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= variants.length) return;
    const copy = [...variants];
    const [picked] = copy.splice(index, 1);
    copy.splice(target, 0, picked);
    onChange(copy);
  }

  function applyPreset(options: readonly string[]) {
    const next: VariantDraftRow[] = options.map((label, idx) => {
      const existing = variants[idx];
      return existing
        ? { ...existing, label }
        : { label, price: '', recipes: [], useCustomModifiers: false, modifierGroups: [], showOnWebsite: true };
    });
    if (variants.length > options.length) {
      for (const extra of variants.slice(options.length)) {
        if (extra.id || String(extra.price).trim() || extra.recipes.length > 0) {
          next.push(extra);
        }
      }
    }
    onChange(next);
  }

  function copyRecipesFrom(sourceIndex: number, targetIndex: number) {
    const source = variants[sourceIndex];
    if (!source) return;
    updateVariant(targetIndex, {
      recipes: source.recipes.map((r) => ({ ...r })),
    });
  }

  return (
    <div className="space-y-3 border-t border-gray-100 pt-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[10px] font-black uppercase tracking-wider text-purple-900 flex items-center gap-1">
          <Layers className="w-3.5 h-3.5" aria-hidden /> Variants &amp; Separate Recipes ({variants.length})
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {VARIANT_PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              onClick={() => applyPreset(preset.options)}
              className="text-[10px] font-bold bg-purple-50 hover:bg-purple-100 text-purple-800 border border-purple-200 px-2 py-1 rounded-lg transition"
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-2.5">
        {variants.map((row, idx) => {
          const titleLabel = row.label.trim() || `Variant #${idx + 1}`;
          const previewName =
            row.customName?.trim() ||
            (groupName.trim() && row.label.trim()
              ? formatVariantDishName(groupName, row.label)
              : 'POS / Receipt name preview');
          const copySources = variants
            .map((other, otherIdx) => ({ other, otherIdx }))
            .filter(({ other, otherIdx }) => otherIdx !== idx && other.recipes.length > 0);

          return (
            <div key={row.id ?? `new_${idx}`} className="p-3 rounded-xl border border-purple-200 bg-purple-50/30 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-[10px] font-black text-purple-900 bg-purple-100 px-2 py-0.5 rounded-full shrink-0">
                    #{idx + 1}
                  </span>
                  <span className="text-[11px] font-medium text-gray-600 truncate" title={previewName}>
                    {previewName}
                  </span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => moveVariant(idx, -1)}
                    aria-label={`Move ${titleLabel} up`}
                    className="p-1 rounded bg-white border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-40"
                  >
                    <ArrowUp className="w-3 h-3" aria-hidden />
                  </button>
                  <button
                    type="button"
                    disabled={idx === variants.length - 1}
                    onClick={() => moveVariant(idx, 1)}
                    aria-label={`Move ${titleLabel} down`}
                    className="p-1 rounded bg-white border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-40"
                  >
                    <ArrowDown className="w-3 h-3" aria-hidden />
                  </button>
                  {variants.length > 2 && (
                    <button
                      type="button"
                      onClick={() => onChange(variants.filter((_, i) => i !== idx))}
                      aria-label={`Remove variant ${titleLabel}`}
                      className={DANGER}
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden />
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  value={row.label}
                  onChange={(e) => updateVariant(idx, { label: e.target.value })}
                  placeholder="Option label (e.g. Small, Medium, Large)"
                  aria-label={`Variant ${idx + 1} label`}
                  className={INPUT}
                />
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={row.price}
                  onChange={(e) => updateVariant(idx, { price: e.target.value })}
                  placeholder="Price (Rs)"
                  aria-label={`Variant ${idx + 1} price`}
                  className={`${INPUT} font-bold text-purple-800`}
                />
              </div>

              {(() => {
                const rawRowPhoto = row.imageUrl ?? '';
                const effectivePreview =
                  row.imageUrl !== undefined ? row.imageUrl.trim() : defaultImageUrl.trim();
                const usesDefault = row.imageUrl === undefined && Boolean(defaultImageUrl.trim());
                return (
                  <div className="flex flex-wrap items-center gap-2 p-2 rounded-xl bg-white border border-purple-100">
                    {effectivePreview ? (
                      <img
                        src={effectivePreview}
                        alt=""
                        className="w-9 h-9 rounded-lg object-cover border border-purple-200 shrink-0 bg-white"
                      />
                    ) : (
                      <div className="w-9 h-9 rounded-lg bg-purple-50 border border-dashed border-purple-200 text-[9px] font-bold text-purple-500 flex items-center justify-center shrink-0">
                        PIC
                      </div>
                    )}
                    <label className="bg-purple-50 hover:bg-purple-100 text-purple-800 border border-purple-200 text-[10px] font-bold px-2.5 py-1.5 rounded-lg flex items-center gap-1 cursor-pointer shrink-0">
                      <ImagePlus className="w-3 h-3" aria-hidden />
                      <span>
                        {compressingIdx === idx
                          ? 'Compressing…'
                          : effectivePreview && !usesDefault
                            ? 'Change'
                            : 'Upload'}
                      </span>
                      <input
                        type="file"
                        accept="image/*"
                        disabled={compressingIdx === idx}
                        aria-label={`Upload photo for ${titleLabel}`}
                        className="sr-only"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          e.target.value = '';
                          void handleVariantImageFile(idx, file);
                        }}
                      />
                    </label>
                    <input
                      type="url"
                      value={rawRowPhoto.startsWith('data:image/') ? '' : rawRowPhoto}
                      onChange={(e) => updateVariant(idx, { imageUrl: e.target.value })}
                      placeholder={
                        rawRowPhoto.startsWith('data:image/')
                          ? 'Compressed photo attached (or paste URL)'
                          : usesDefault
                            ? 'Using card default photo (or paste custom URL)'
                            : 'Custom photo URL (optional)'
                      }
                      aria-label={`Photo URL for ${titleLabel}`}
                      className={`${INPUT} flex-1 min-w-[140px] py-1.5`}
                    />
                    {effectivePreview && (
                      <button
                        type="button"
                        onClick={() => updateVariant(idx, { imageUrl: '' })}
                        aria-label={`Remove photo for ${titleLabel}`}
                        className="text-[10px] font-bold text-red-600 hover:bg-red-50 px-2 py-1.5 rounded-lg shrink-0"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                );
              })()}

              <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-gray-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={groupShowOnWebsite && row.showOnWebsite !== false}
                  disabled={!groupShowOnWebsite}
                  onChange={(e) => updateVariant(idx, { showOnWebsite: e.target.checked })}
                  className="rounded accent-emerald-600 w-3.5 h-3.5 disabled:opacity-50"
                />
                <span>Show &quot;{titleLabel}&quot; on Website</span>
              </label>

              <div className="bg-white rounded-xl border border-purple-100 p-2.5 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[10px] font-black uppercase tracking-wider text-gray-700">
                    Ingredients for {titleLabel} ({row.recipes.length})
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {copySources.length > 0 && (
                      <select
                        value=""
                        aria-label={`Copy ingredients into ${titleLabel}`}
                        onChange={(e) => {
                          if (e.target.value !== '') copyRecipesFrom(Number(e.target.value), idx);
                        }}
                        className="text-[10px] font-semibold bg-gray-50 border border-gray-200 rounded-lg px-2 py-1 text-gray-700 focus:outline-none focus:ring-2 focus:ring-purple-500"
                      >
                        <option value="">Copy from sibling…</option>
                        {copySources.map(({ other, otherIdx }) => (
                          <option key={otherIdx} value={otherIdx}>
                            {other.label.trim() || `Variant #${otherIdx + 1}`} ({other.recipes.length})
                          </option>
                        ))}
                      </select>
                    )}
                    {onRequestImport && (
                      <button
                        type="button"
                        onClick={() => onRequestImport(idx)}
                        className="text-[10px] font-black text-purple-800 bg-purple-50 border border-purple-200 px-2 py-1 rounded-lg hover:bg-purple-100 flex items-center gap-1"
                      >
                        <CopyPlus className="w-3 h-3" aria-hidden /> Import from dishes
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        updateVariant(idx, {
                          recipes: [...row.recipes, { inventoryId: '', qtyRequired: '' }],
                        })
                      }
                      className="text-[10px] font-black text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-1 rounded-lg hover:bg-indigo-100"
                    >
                      + Add ingredient
                    </button>
                  </div>
                </div>
                <RecipeRows
                  rows={row.recipes}
                  inventory={inventory}
                  onChange={(nextRecipes) => updateVariant(idx, { recipes: nextRecipes })}
                  emptyText={`No ingredients for ${titleLabel} — will not deduct stock when sold.`}
                />
              </div>

              <div className="space-y-1.5">
                <label className="flex items-center gap-2 text-xs text-gray-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(row.useCustomModifiers)}
                    onChange={(e) =>
                      updateVariant(idx, {
                        useCustomModifiers: e.target.checked,
                        modifierGroups: row.modifierGroups ?? [],
                      })
                    }
                    className="rounded accent-purple-600 w-4 h-4 shrink-0"
                  />
                  <span>
                    Custom extras for <strong>{titleLabel}</strong> (override shared dish extras)
                  </span>
                </label>
                {row.useCustomModifiers && (
                  <div className="bg-white rounded-xl border border-purple-100 p-2.5">
                    <DishModifierEditor
                      groups={row.modifierGroups ?? []}
                      onChange={(nextGroups) => updateVariant(idx, { modifierGroups: nextGroups })}
                      label={`Custom extras for ${titleLabel}`}
                    />
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <button
        type="button"
        onClick={() =>
          onChange([
            ...variants,
            { label: '', price: '', recipes: [], useCustomModifiers: false, modifierGroups: [], showOnWebsite: true },
          ])
        }
        className="w-full py-2 rounded-xl border border-dashed border-purple-300 text-xs font-bold text-purple-800 bg-purple-50/40 hover:bg-purple-50 flex items-center justify-center gap-1 transition"
      >
        <Plus className="w-3.5 h-3.5" aria-hidden /> Add another variant
      </button>
    </div>
  );
}

/**
 * Lets Admins merge 2+ pre-existing standalone dishes into a single POS variant card
 * without altering their existing recipes, prices, or sales history.
 */
export function BindExistingItemsSection({
  menu,
  categories,
  recipesByItem,
  username,
  notify,
}: {
  menu: MenuItem[];
  categories: Category[];
  recipesByItem: Map<string, Recipe[]>;
  username: string;
  notify: (message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [filterText, setFilterText] = useState('');
  const [selected, setSelected] = useState<Array<{ id: string; label: string }>>([]);
  const [groupName, setGroupName] = useState('');
  const [groupNameTouched, setGroupNameTouched] = useState(false);
  const [categoryId, setCategoryId] = useState('');
  const [busy, setBusy] = useState(false);

  const query = filterText.trim().toLowerCase();
  const eligible = menu
    .filter((item) => !item.variantGroupId && !item.soldByWeight && !item.isDeal)
    .filter((item) => !query || item.name.toLowerCase().includes(query))
    .sort((a, b) => a.name.localeCompare(b.name));

  const selectedIds = new Set(selected.map((s) => s.id));
  const menuById = new Map(menu.map((m) => [m.id, m]));

  function toggleItem(item: MenuItem) {
    const exists = selectedIds.has(item.id);
    if (exists) {
      const next = selected.filter((s) => s.id !== item.id);
      if (!groupNameTouched && next.length >= 2) {
        const inferred = inferCommonGroupName(
          next.map((entry) => menuById.get(entry.id)?.name || ''),
        );
        setGroupName(inferred);
        setSelected(
          next.map((entry) => ({
            id: entry.id,
            label: inferVariantLabel(menuById.get(entry.id)?.name || '', inferred),
          })),
        );
      } else {
        setSelected(next);
      }
      return;
    }

    const rawNext = [...selected, { id: item.id, label: item.name }];
    if (!categoryId && item.categoryId) setCategoryId(item.categoryId);

    if (!groupNameTouched && rawNext.length >= 2) {
      const inferred = inferCommonGroupName(
        rawNext.map((entry) => menuById.get(entry.id)?.name || ''),
      );
      setGroupName(inferred);
      setSelected(
        rawNext.map((entry) => ({
          id: entry.id,
          label: inferVariantLabel(menuById.get(entry.id)?.name || '', inferred),
        })),
      );
    } else if (groupName.trim()) {
      setSelected([
        ...selected,
        { id: item.id, label: inferVariantLabel(item.name, groupName) },
      ]);
    } else {
      setSelected(rawNext);
    }
  }

  function autofillLabels() {
    if (!groupName.trim()) return;
    setSelected((rows) =>
      rows.map((entry) => ({
        ...entry,
        label: inferVariantLabel(menuById.get(entry.id)?.name || '', groupName),
      })),
    );
  }

  function moveSelected(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= selected.length) return;
    const copy = [...selected];
    const [picked] = copy.splice(index, 1);
    copy.splice(target, 0, picked);
    setSelected(copy);
  }

  async function bindNow() {
    setBusy(true);
    try {
      const count = selected.length;
      const targetName = groupName.trim();
      await bindExistingMenuItems(
        {
          groupName: targetName,
          categoryId: categoryId || categories[0]?.id || '',
          items: selected,
        },
        username,
      );
      setSelected([]);
      setGroupName('');
      setGroupNameTouched(false);
      setCategoryId('');
      notify(`Bound ${count} items into "${targetName}".`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not bind selected items.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="p-3 rounded-xl border border-indigo-200 bg-indigo-50/30 space-y-2.5">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex items-center justify-between gap-2 text-left"
      >
        <span className="text-[10px] font-black uppercase tracking-wider text-indigo-900 flex items-center gap-1.5">
          {open ? <ChevronDown className="w-3.5 h-3.5" aria-hidden /> : <ChevronRight className="w-3.5 h-3.5" aria-hidden />}
          Bind existing items into 1 card
        </span>
        <span className="text-[11px] font-medium text-indigo-700">
          {selected.length > 0 ? `${selected.length} selected` : 'Merge 2+ dishes'}
        </span>
      </button>

      {open && (
        <div className="space-y-3 pt-1">
          <p className="text-[11px] text-gray-600">
            Select 2 or more standalone dishes (for example Small, Medium, Large, XL pizzas) to group them into one POS card while keeping each dish&apos;s own photo, recipe, and sales history on the Website.
          </p>

          <input
            type="text"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Filter standalone dishes..."
            aria-label="Filter standalone dishes to bind"
            className={`${INPUT} w-full bg-white`}
          />

          {eligible.length === 0 ? (
            <p className="text-[11px] text-gray-500 text-center py-2">
              No eligible standalone items match.
            </p>
          ) : (
            <ul className="max-h-40 overflow-y-auto custom-scrollbar space-y-1 pr-1">
              {eligible.map((item) => {
                const checked = selectedIds.has(item.id);
                const recipeCount = (recipesByItem.get(item.id) || []).length;
                return (
                  <li key={item.id}>
                    <label
                      className={`flex items-center justify-between gap-2 p-2 rounded-lg border text-xs cursor-pointer transition ${
                        checked
                          ? 'bg-white border-indigo-400 ring-1 ring-indigo-300'
                          : 'bg-white/80 border-gray-200 hover:bg-white'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleItem(item)}
                          className="rounded accent-indigo-600 w-4 h-4 shrink-0"
                        />
                        {item.imageUrl ? (
                          <img
                            src={item.imageUrl}
                            alt=""
                            className="w-7 h-7 rounded-md object-cover border border-gray-200 shrink-0"
                          />
                        ) : null}
                        <span className="font-semibold text-gray-800 truncate">{item.name}</span>
                      </span>
                      <span className="text-[11px] text-gray-500 shrink-0 tabular-nums">
                        {formatAmount(item.price)} · {recipeCount} ing.
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}

          {selected.length >= 2 && (
            <div className="bg-white rounded-xl border border-indigo-200 p-3 space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  value={groupName}
                  onChange={(e) => {
                    setGroupNameTouched(true);
                    setGroupName(e.target.value);
                  }}
                  placeholder="Card name (e.g. Tikka Pizza)"
                  aria-label="Bound card name"
                  className={INPUT}
                />
                <select
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                  aria-label="Bound card category"
                  className={INPUT}
                >
                  <option value="">Select category...</option>
                  {categories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-[10px] font-black uppercase tracking-wider text-gray-600">
                  Option labels &amp; order
                </span>
                <button
                  type="button"
                  onClick={autofillLabels}
                  className="text-[10px] font-bold text-indigo-700 hover:underline"
                >
                  Auto-fill labels
                </button>
              </div>

              <ul className="space-y-1.5">
                {selected.map((entry, idx) => {
                  const item = menuById.get(entry.id);
                  return (
                    <li key={entry.id} className="flex items-center gap-1.5">
                      {item?.imageUrl ? (
                        <img
                          src={item.imageUrl}
                          alt=""
                          className="w-7 h-7 rounded-md object-cover border border-gray-200 shrink-0"
                        />
                      ) : null}
                      <span className="text-[11px] text-gray-600 truncate flex-1" title={item?.name}>
                        {item?.name} ({formatAmount(item?.price || 0)})
                      </span>
                      <input
                        type="text"
                        value={entry.label}
                        onChange={(e) =>
                          setSelected((rows) =>
                            rows.map((r, i) => (i === idx ? { ...r, label: e.target.value } : r)),
                          )
                        }
                        placeholder="Label (e.g. Small)"
                        aria-label={`Option label for ${item?.name || entry.id}`}
                        className={`${INPUT} w-28 sm:w-36`}
                      />
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => moveSelected(idx, -1)}
                        aria-label={`Move ${item?.name || 'option'} up`}
                        className="p-1.5 rounded bg-gray-50 border border-gray-200 disabled:opacity-40"
                      >
                        <ArrowUp className="w-3 h-3" aria-hidden />
                      </button>
                      <button
                        type="button"
                        disabled={idx === selected.length - 1}
                        onClick={() => moveSelected(idx, 1)}
                        aria-label={`Move ${item?.name || 'option'} down`}
                        className="p-1.5 rounded bg-gray-50 border border-gray-200 disabled:opacity-40"
                      >
                        <ArrowDown className="w-3 h-3" aria-hidden />
                      </button>
                    </li>
                  );
                })}
              </ul>

              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void bindNow()}
                  className="bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold px-3.5 py-2 rounded-xl disabled:opacity-50"
                >
                  {busy ? 'Binding...' : `Bind ${selected.length} items into 1 card`}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
