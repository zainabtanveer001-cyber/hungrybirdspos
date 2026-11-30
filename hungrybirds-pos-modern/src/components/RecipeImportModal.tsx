import { useState } from 'react';
import { Check, Layers, Plus, Search, Trash2, X } from 'lucide-react';
import {
  IMPORT_MULTIPLIER_PRESETS,
  roundRecipeQty,
  scaleIngredientQty,
  stageDishIngredients,
} from '../lib/recipeImport';
import type { DuplicateMergeMode, RecipeSourceDish, StagedIngredient } from '../lib/recipeImport';
import { Modal } from './Modal';
import type { InventoryItem } from '../lib/db/types';

const MERGE_MODES: ReadonlyArray<{ mode: DuplicateMergeMode; label: string; hint: string }> = [
  { mode: 'sum', label: 'Combine / Sum', hint: 'Adds overlapping quantities together (e.g. 0.1 + 0.15 = 0.25).' },
  { mode: 'replace', label: 'Replace existing', hint: 'Overwrites duplicate ingredients with the imported quantity.' },
  { mode: 'skip', label: 'Skip duplicates', hint: 'Keeps existing quantities unchanged and adds only missing ingredients.' },
];

export function RecipeImportModal({
  targetLabel,
  sources,
  inventory,
  existingInventoryIds,
  onImport,
  onCancel,
}: {
  targetLabel: string;
  sources: RecipeSourceDish[];
  inventory: InventoryItem[];
  existingInventoryIds: readonly string[];
  onImport: (staged: StagedIngredient[], mode: DuplicateMergeMode) => void;
  onCancel: () => void;
}) {
  const [mergeMode, setMergeMode] = useState<DuplicateMergeMode>('sum');
  const [search, setSearch] = useState('');
  const [selectedDishId, setSelectedDishId] = useState<string>(() => sources[0]?.id ?? '');
  const [multiplierRaw, setMultiplierRaw] = useState<string>('1');
  const [checkedIds, setCheckedIds] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {};
    for (const line of sources[0]?.recipes ?? []) {
      initial[line.inventoryId] = true;
    }
    return initial;
  });
  const [staged, setStaged] = useState<StagedIngredient[]>([]);
  const [qtyInputs, setQtyInputs] = useState<Record<string, string>>({});
  const [lastAddedNote, setLastAddedNote] = useState<string | null>(null);

  const inventoryById = new Map(inventory.map((inv) => [inv.id, inv]));
  const existingSet = new Set(existingInventoryIds);
  const stagedSet = new Set(staged.map((s) => s.inventoryId));

  const query = search.trim().toLowerCase();
  const visibleSources = query
    ? sources.filter(
        (d) =>
          d.name.toLowerCase().includes(query) ||
          d.categoryName.toLowerCase().includes(query),
      )
    : sources;

  const activeDish =
    sources.find((d) => d.id === selectedDishId) ??
    visibleSources[0] ??
    sources[0] ??
    null;

  const parsedMultiplier = Number.parseFloat(multiplierRaw);
  const effectiveMultiplier =
    Number.isFinite(parsedMultiplier) && parsedMultiplier > 0 ? parsedMultiplier : 0;

  const pickedLines = activeDish
    ? activeDish.recipes.filter((line) => checkedIds[line.inventoryId])
    : [];

  const effectiveStaged: StagedIngredient[] = staged
    .map((item) => {
      const typed = Number.parseFloat(qtyInputs[item.inventoryId] ?? String(item.qty));
      return {
        ...item,
        qty: roundRecipeQty(Number.isFinite(typed) ? typed : item.qty),
      };
    })
    .filter((item) => item.qty > 0);

  function selectDish(dish: RecipeSourceDish) {
    setSelectedDishId(dish.id);
    setMultiplierRaw('1');
    const nextChecked: Record<string, boolean> = {};
    for (const line of dish.recipes) {
      nextChecked[line.inventoryId] = true;
    }
    setCheckedIds(nextChecked);
  }

  function setAllForActive(checked: boolean) {
    if (!activeDish) return;
    const nextChecked: Record<string, boolean> = {};
    for (const line of activeDish.recipes) {
      nextChecked[line.inventoryId] = checked;
    }
    setCheckedIds(nextChecked);
  }

  function addSelectedToTray() {
    if (!activeDish || pickedLines.length === 0 || effectiveMultiplier <= 0) return;
    const nextStaged = stageDishIngredients(
      effectiveStaged,
      pickedLines,
      activeDish.name,
      effectiveMultiplier,
      mergeMode,
    );
    const nextInputs: Record<string, string> = {};
    for (const item of nextStaged) {
      nextInputs[item.inventoryId] = String(item.qty);
    }
    setStaged(nextStaged);
    setQtyInputs(nextInputs);
    setLastAddedNote(
      `Staged ${pickedLines.length} ingredient${pickedLines.length === 1 ? '' : 's'} from ${activeDish.name} — pick another dish or click Import.`,
    );
  }

  function removeFromTray(inventoryId: string) {
    setStaged((prev) => prev.filter((item) => item.inventoryId !== inventoryId));
    setQtyInputs((prev) => {
      const next = { ...prev };
      delete next[inventoryId];
      return next;
    });
  }

  function clearTray() {
    setStaged([]);
    setQtyInputs({});
    setLastAddedNote(null);
  }

  const activeModeHint = MERGE_MODES.find((m) => m.mode === mergeMode)?.hint ?? '';

  return (
    <Modal
      title={`Import Ingredients — ${targetLabel}`}
      onClose={onCancel}
      wide
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-[#526066] tabular-nums">
            {effectiveStaged.length > 0
              ? `${effectiveStaged.length} ingredient${effectiveStaged.length === 1 ? '' : 's'} ready to copy into recipe`
              : 'Select ingredients from one or more dishes'}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="px-4 h-10 rounded-[8px] font-medium border border-[#788991] bg-white text-[#000000] hover:bg-[#eff6ff] transition text-xs"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={effectiveStaged.length === 0}
              onClick={() => onImport(effectiveStaged, mergeMode)}
              className="px-4 h-10 rounded-[8px] font-semibold bg-emerald-700 hover:bg-emerald-800 text-white disabled:opacity-45 transition text-xs tabular-nums"
            >
              Import {effectiveStaged.length} ingredient{effectiveStaged.length === 1 ? '' : 's'}
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="p-3 rounded-2xl bg-[#eff6ff] border border-[#e0edff] space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[#273238]">Duplicate ingredients handling</span>
            <div role="group" aria-label="Duplicate ingredient merge mode" className="flex flex-wrap gap-1.5">
              {MERGE_MODES.map(({ mode, label }) => {
                const active = mergeMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setMergeMode(mode)}
                    className={`px-2.5 min-h-8 rounded-[8px] text-xs font-semibold border transition ${
                      active
                        ? 'bg-[#2941e0] text-white border-[#2941e0]'
                        : 'bg-white text-[#273238] border-[#788991] hover:bg-white/80 hover:border-[#2941e0]'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
          <p className="text-xs text-[#526066]">{activeModeHint}</p>
        </div>

        {sources.length === 0 ? (
          <div className="text-center py-8 px-4 rounded-2xl border border-[#e0edff] bg-white space-y-1.5">
            <p className="text-sm font-semibold text-[#273238]">No other dishes have recipe ingredients yet.</p>
            <p className="text-xs text-[#616f75]">
              Add ingredients to another dish first, then import and combine them here.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <section className="rounded-2xl border border-[#e0edff] bg-white p-3 space-y-2.5 flex flex-col">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#526066] absolute left-3 top-1/2 -translate-y-1/2" aria-hidden />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search dishes with recipes..."
                  aria-label="Search dishes with recipes"
                  className="w-full pl-8 pr-8 h-9 text-xs border border-[#788991] rounded-[8px] bg-white text-[#000000] placeholder:text-[#616f75] focus:outline-none focus:ring-2 focus:ring-[#2941e0]"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    aria-label="Clear recipe source search"
                    className="w-7 h-7 rounded-[6px] flex items-center justify-center text-[#526066] hover:bg-[#eff6ff] absolute right-1 top-1/2 -translate-y-1/2"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden />
                  </button>
                )}
              </div>

              {visibleSources.length === 0 ? (
                <p className="text-xs text-[#616f75] text-center py-6">No matching dishes have recipes.</p>
              ) : (
                <ul className="space-y-1.5 max-h-60 overflow-y-auto custom-scrollbar pr-1">
                  {visibleSources.map((dish) => {
                    const selected = activeDish?.id === dish.id;
                    return (
                      <li key={dish.id}>
                        <button
                          type="button"
                          onClick={() => selectDish(dish)}
                          aria-pressed={selected}
                          className={`w-full text-left p-2.5 rounded-xl border transition flex items-center justify-between gap-2 ${
                            selected
                              ? 'border-[#2941e0] bg-[#eff6ff] ring-1 ring-[#2941e0]/30'
                              : 'border-[#e0edff] bg-white hover:bg-[#eff6ff]/50'
                          }`}
                        >
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-[#000000] truncate flex items-center gap-1.5">
                              {dish.isSiblingDraft && <Layers className="w-3 h-3 text-[#5b3ee0] shrink-0" aria-hidden />}
                              <span className="truncate">{dish.name}</span>
                            </p>
                            <p className="text-[11px] text-[#526066] truncate">{dish.categoryName}</p>
                          </div>
                          <span className="text-[11px] font-semibold bg-white border border-[#e0edff] text-[#2941e0] px-2 py-0.5 rounded-[88px] shrink-0 tabular-nums">
                            {dish.recipes.length} ing.
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section className="rounded-2xl border border-[#e0edff] bg-white p-3 space-y-2.5 flex flex-col">
              {activeDish ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-[#000000] truncate">{activeDish.name}</p>
                      <p className="text-[11px] text-[#526066]">{activeDish.recipes.length} ingredient(s) available</p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => setAllForActive(true)}
                        className="text-[11px] font-semibold text-[#2941e0] hover:underline"
                      >
                        Select all
                      </button>
                      <button
                        type="button"
                        onClick={() => setAllForActive(false)}
                        className="text-[11px] font-semibold text-[#526066] hover:underline"
                      >
                        Clear
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 p-2 rounded-xl bg-[#f8fafd] border border-[#e0edff]">
                    <span className="text-[11px] font-semibold text-[#273238]">Scale qty</span>
                    <div className="flex flex-wrap items-center gap-1">
                      {IMPORT_MULTIPLIER_PRESETS.map((preset) => {
                        const active = Math.abs(effectiveMultiplier - preset) < 0.001;
                        return (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => setMultiplierRaw(String(preset))}
                            aria-pressed={active}
                            className={`px-2 min-h-7 rounded-[6px] text-[11px] font-semibold border tabular-nums transition ${
                              active
                                ? 'bg-[#2941e0] text-white border-[#2941e0]'
                                : 'bg-white text-[#273238] border-[#788991] hover:border-[#2941e0]'
                            }`}
                          >
                            ×{preset}
                          </button>
                        );
                      })}
                      <input
                        type="number"
                        min={0.01}
                        step="0.1"
                        value={multiplierRaw}
                        onChange={(e) => setMultiplierRaw(e.target.value)}
                        aria-label="Custom quantity multiplier"
                        className="w-16 h-7 px-2 text-xs text-right border border-[#788991] rounded-[6px] bg-white text-[#000000] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#2941e0]"
                      />
                    </div>
                  </div>

                  <ul className="space-y-1.5 max-h-44 overflow-y-auto custom-scrollbar pr-1">
                    {activeDish.recipes.map((line) => {
                      const inv = inventoryById.get(line.inventoryId);
                      const invName = inv?.name || line.inventoryId;
                      const unit = inv?.unit || '';
                      const checked = Boolean(checkedIds[line.inventoryId]);
                      const scaledQty =
                        effectiveMultiplier > 0 ? scaleIngredientQty(line.qtyRequired, effectiveMultiplier) : 0;
                      const showScaled = effectiveMultiplier > 0 && Math.abs(effectiveMultiplier - 1) >= 0.001;

                      return (
                        <li key={line.inventoryId}>
                          <label
                            className={`flex items-center justify-between gap-2 p-2 rounded-xl border text-xs cursor-pointer transition ${
                              checked
                                ? 'border-[#2941e0] bg-[#eff6ff]/40'
                                : 'border-[#e0edff] bg-white hover:bg-[#eff6ff]/20'
                            }`}
                          >
                            <span className="flex items-center gap-2 min-w-0">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) =>
                                  setCheckedIds((prev) => ({
                                    ...prev,
                                    [line.inventoryId]: e.target.checked,
                                  }))
                                }
                                className="rounded accent-[#2941e0] w-4 h-4 shrink-0"
                              />
                              <span className="font-medium text-[#000000] truncate">{invName}</span>
                              {existingSet.has(line.inventoryId) && (
                                <span className="text-[10px] font-semibold bg-amber-50 text-amber-900 border border-amber-300 px-1.5 py-0.5 rounded-[88px] shrink-0">
                                  In recipe
                                </span>
                              )}
                              {stagedSet.has(line.inventoryId) && (
                                <span className="text-[10px] font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200 px-1.5 py-0.5 rounded-[88px] shrink-0">
                                  In tray
                                </span>
                              )}
                            </span>
                            <span className="text-xs font-semibold text-[#2941e0] tabular-nums shrink-0">
                              {showScaled
                                ? `${line.qtyRequired} → ${scaledQty}`
                                : line.qtyRequired}
                              {unit ? ` ${unit}` : ''}
                            </span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>

                  <button
                    type="button"
                    disabled={pickedLines.length === 0 || effectiveMultiplier <= 0}
                    onClick={addSelectedToTray}
                    className="w-full min-h-9 rounded-[8px] bg-[#2941e0] hover:bg-[#1f35c4] text-white text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-45 transition"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden />
                    Add {pickedLines.length} selected to tray
                  </button>
                </>
              ) : (
                <p className="text-xs text-[#616f75] text-center py-8">Select a dish on the left to pick ingredients.</p>
              )}
            </section>
          </div>
        )}

        {lastAddedNote && (
          <div
            role="status"
            className="flex items-center gap-2 px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-medium text-emerald-900"
          >
            <Check className="w-3.5 h-3.5 shrink-0" aria-hidden />
            <span>{lastAddedNote}</span>
          </div>
        )}

        <section className="rounded-2xl border border-[#e0edff] bg-[#f8fafd] p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-bold uppercase tracking-wide text-[#273238]">
              Ingredients to import ({effectiveStaged.length})
            </h3>
            {staged.length > 0 && (
              <button
                type="button"
                onClick={clearTray}
                className="text-xs font-semibold text-red-700 hover:underline"
              >
                Clear tray
              </button>
            )}
          </div>

          {staged.length === 0 ? (
            <p className="text-xs text-[#616f75] py-2">
              No ingredients staged yet — pick some from Dish 1 above, click “Add selected to tray”, then repeat with any other dish.
            </p>
          ) : (
            <ul className="space-y-1.5 max-h-48 overflow-y-auto custom-scrollbar pr-1">
              {staged.map((item) => {
                const inv = inventoryById.get(item.inventoryId);
                const invName = inv?.name || item.inventoryId;
                const unit = inv?.unit || '';
                const inputVal = qtyInputs[item.inventoryId] ?? String(item.qty);
                return (
                  <li
                    key={item.inventoryId}
                    className="p-2 rounded-xl bg-white border border-[#e0edff] flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-[#000000] truncate">{invName}</p>
                      {item.sources.length > 0 && (
                        <p className="text-[11px] text-[#526066] truncate">
                          From: {item.sources.join(', ')}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <input
                        type="number"
                        min={0.001}
                        step="0.01"
                        value={inputVal}
                        onChange={(e) => {
                          const raw = e.target.value;
                          setQtyInputs((prev) => ({ ...prev, [item.inventoryId]: raw }));
                          const parsed = roundRecipeQty(Number.parseFloat(raw));
                          if (parsed > 0) {
                            setStaged((prev) =>
                              prev.map((s) =>
                                s.inventoryId === item.inventoryId ? { ...s, qty: parsed } : s,
                              ),
                            );
                          }
                        }}
                        aria-label={`Imported quantity for ${invName}`}
                        className="w-20 h-8 px-2 text-xs text-right border border-[#788991] rounded-[8px] bg-white text-[#000000] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#2941e0]"
                      />
                      {unit && <span className="text-xs text-[#526066] min-w-6">{unit}</span>}
                      <button
                        type="button"
                        onClick={() => removeFromTray(item.inventoryId)}
                        aria-label={`Remove ${invName} from import tray`}
                        className="w-8 h-8 rounded-[8px] bg-red-50 hover:bg-red-100 text-red-700 flex items-center justify-center"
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
  );
}
