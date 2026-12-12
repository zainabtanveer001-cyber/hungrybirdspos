import { useState } from 'react';
import { AlertTriangle, Download, Plus, Search, Trash2 } from 'lucide-react';
import { db } from '../lib/db';
import { useLive } from '../lib/useLive';
import {
  formatCompactStockQty,
  formatLowStockItemSummary,
  getEffectiveLowStockThreshold,
  getLowStockItems,
  getLowStockThreshold,
  getStockAlertLevel,
  hasCustomLowStockThreshold,
  isLowStockItem,
  newInventoryId,
  normalizeQuantity,
  roundStockQty,
  setLowStockThreshold,
  sortInventoryByUrgency,
} from '../lib/inventory';
import { pushInventory } from '../lib/sync';
import { formatAmount } from '../lib/format';
import { downloadCsv, datedFilename } from '../lib/export';
import { Modal } from './Modal';
import type { InventoryItem } from '../lib/db/types';

type EditableField = 'name' | 'stock' | 'unit' | 'cost' | 'lowStockThreshold';

const BLANK = { name: '', stock: '', unit: '', cost: '', lowStockThreshold: '' };

export function InventoryModal({ onClose, notify, initialFilter = 'all' }: {
  onClose: () => void;
  notify: (message: string) => void;
  initialFilter?: 'all' | 'low';
}) {
  const items = useLive(() => db.inventory.toArray(), []) ?? [];
  const savedThreshold = useLive(() => getLowStockThreshold(), []) ?? 5;
  const [search, setSearch] = useState('');
  const [stockFilter, setStockFilter] = useState<'all' | 'low'>(initialFilter);
  const [draft, setDraft] = useState(BLANK);
  const [editing, setEditing] = useState<Record<string, Partial<Record<EditableField, string>>>>({});
  const [threshold, setThreshold] = useState<string | null>(null);

  const lowStockItems = getLowStockItems(items, savedThreshold);
  const hasCustomLow = lowStockItems.some(hasCustomLowStockThreshold);
  const outOfStockCount = lowStockItems.filter((i) => roundStockQty(Number(i.stock) || 0) <= 0).length;
  const query = search.trim().toLowerCase();
  const filtered = sortInventoryByUrgency(
    items.filter((i) => {
      if (stockFilter === 'low' && !isLowStockItem(i, savedThreshold)) return false;
      return !query || i.name.toLowerCase().includes(query);
    }),
    savedThreshold,
  );

  async function add() {
    const stock = normalizeQuantity(draft.stock);
    const cost = draft.cost.trim() ? normalizeQuantity(draft.cost) : 0;
    const rawWarn = draft.lowStockThreshold.trim();
    const customWarn = rawWarn ? normalizeQuantity(rawWarn) : undefined;
    if (!draft.name.trim() || stock === null) {
      notify('Enter an ingredient name and a valid stock quantity.');
      return;
    }
    if (cost === null) {
      notify('Cost must be a non-negative number.');
      return;
    }
    if (customWarn === null) {
      notify('Warn-below limit must be a non-negative number.');
      return;
    }
    const id = newInventoryId();
    const record: InventoryItem = {
      id,
      name: draft.name.trim(),
      stock,
      unit: draft.unit.trim() || 'pcs',
      cost,
      ...(customWarn !== undefined ? { lowStockThreshold: roundStockQty(customWarn) } : {}),
    };
    await db.inventory.put(record);
    pushInventory(id);
    setDraft(BLANK);
    notify('Ingredient added.');
  }

  async function save(item: InventoryItem) {
    const patch = editing[item.id] || {};
    const name = (patch.name ?? item.name).trim();
    const stock = normalizeQuantity(patch.stock ?? item.stock);
    const rawCost = patch.cost !== undefined ? String(patch.cost).trim() : String(item.cost ?? '');
    const cost = rawCost ? normalizeQuantity(rawCost) : 0;
    const rawWarn =
      'lowStockThreshold' in patch
        ? String(patch.lowStockThreshold ?? '').trim()
        : item.lowStockThreshold != null
          ? String(item.lowStockThreshold)
          : '';
    const customWarn = rawWarn ? normalizeQuantity(rawWarn) : undefined;
    if (!name || stock === null) {
      notify('Ingredient name and stock quantity cannot be empty.');
      return;
    }
    if (cost === null) {
      notify('Cost must be a non-negative number.');
      return;
    }
    if (customWarn === null) {
      notify('Warn-below limit must be a non-negative number.');
      return;
    }
    const updated: InventoryItem = {
      ...item,
      name,
      stock,
      unit: (patch.unit ?? item.unit).trim() || 'pcs',
      cost,
    };
    if (customWarn !== undefined) {
      updated.lowStockThreshold = roundStockQty(customWarn);
    } else {
      delete updated.lowStockThreshold;
    }
    await db.inventory.put(updated);
    pushInventory(item.id);
    setEditing((current) => {
      const next = { ...current };
      delete next[item.id];
      return next;
    });
    notify(`${name} saved.`);
  }

  async function remove(item: InventoryItem) {
    const used = await db.recipes.where('inventoryId').equals(item.id).count();
    if (used > 0 && !window.confirm(`${used} recipe(s) reference this item. Delete anyway? (Recipes are kept but orphaned.)`)) return;
    await db.inventory.delete(item.id);
    await pushInventory(item.id);
    notify(`${item.name} deleted.`);
  }

  async function commitThreshold() {
    const value = normalizeQuantity(threshold ?? '');
    if (value === null) {
      notify('Enter a valid non-negative threshold.');
      return;
    }
    await setLowStockThreshold(value);
    setThreshold(null);
    notify('Low stock threshold updated.');
  }

  function exportCsv() {
    downloadCsv(
      datedFilename('Inventory_Export'),
      ['ID', 'Name', 'Stock', 'Unit', 'Cost Per Unit', 'Warn Below'],
      items.map((item) => [
        item.id,
        item.name,
        Number(item.stock || 0).toFixed(2),
        item.unit || '',
        Number(item.cost || 0).toFixed(2),
        hasCustomLowStockThreshold(item)
          ? formatCompactStockQty(Number(item.lowStockThreshold))
          : `Default (${formatCompactStockQty(savedThreshold)})`,
      ]),
    );
    notify(`${items.length} ingredients exported.`);
  }

  return (
    <Modal title="Raw Ingredients & Inventory" onClose={onClose} wide>
      <div className="space-y-4">
        <div className="bg-white p-3 rounded-2xl border border-gray-100 shadow-sm space-y-2">
          <h4 className="text-xs font-black text-gray-800 uppercase tracking-wider">Add New Ingredient</h4>
          <div className="grid grid-cols-2 lg:grid-cols-6 gap-2">
            {(['name', 'stock', 'unit', 'cost', 'lowStockThreshold'] as const).map((field) => {
              const isNum = field === 'stock' || field === 'cost' || field === 'lowStockThreshold';
              const placeholder =
                field === 'name'
                  ? 'Item Name'
                  : field === 'stock'
                    ? 'Stock'
                    : field === 'unit'
                      ? 'Unit'
                      : field === 'cost'
                        ? 'Cost'
                        : `Warn < ${formatCompactStockQty(savedThreshold)}`;
              return (
                <input
                  key={field}
                  type={isNum ? 'number' : 'text'}
                  min={isNum ? 0 : undefined}
                  step={isNum ? 'any' : undefined}
                  value={draft[field]}
                  onChange={(e) => setDraft((d) => ({ ...d, [field]: e.target.value }))}
                  onKeyDown={(e) => e.key === 'Enter' && add()}
                  placeholder={placeholder}
                  aria-label={`New ingredient ${field}`}
                  className="p-2.5 text-xs ring-1 ring-gray-200 rounded-xl bg-gray-50/50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 shadow-inner min-w-0"
                />
              );
            })}
            <button
              type="button"
              onClick={add}
              className="bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold px-3 py-2.5 rounded-xl flex items-center justify-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden /> Add
            </button>
          </div>
        </div>

        {lowStockItems.length > 0 && (
          <div
            role="alert"
            className="rounded-2xl bg-red-50 border border-red-300 p-3 space-y-2 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 font-semibold text-red-900">
                <AlertTriangle className="w-4 h-4 text-red-700 shrink-0" aria-hidden />
                <span>
                  {lowStockItems.length} low stock {lowStockItems.length === 1 ? 'item' : 'items'}
                  {hasCustomLow ? '' : ` (below ${formatCompactStockQty(savedThreshold)})`}
                </span>
                {outOfStockCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-red-600 text-white text-[11px] font-bold tabular-nums">
                    {outOfStockCount} out of stock
                  </span>
                )}
              </div>
              <span className="text-[11px] font-medium text-red-800">Click an item pill to jump to it</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {lowStockItems.map((item) => {
                const isOut = roundStockQty(Number(item.stock) || 0) <= 0;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSearch(item.name)}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border transition tabular-nums ${
                      isOut
                        ? 'bg-red-600 text-white border-red-700 hover:bg-red-700'
                        : 'bg-white text-red-800 border-red-300 hover:bg-red-100'
                    }`}
                  >
                    {formatLowStockItemSummary(item)}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Filter inventory by stock status" className="inline-flex rounded-xl border border-gray-200 bg-white p-0.5 shrink-0">
            <button
              type="button"
              aria-pressed={stockFilter === 'all'}
              onClick={() => setStockFilter('all')}
              className={`px-2.5 py-1.5 rounded-[10px] text-xs font-semibold transition ${
                stockFilter === 'all' ? 'bg-[#2941e0] text-white' : 'text-[#273238] hover:bg-[#eff6ff]'
              }`}
            >
              All ({items.length})
            </button>
            <button
              type="button"
              aria-pressed={stockFilter === 'low'}
              onClick={() => setStockFilter('low')}
              className={`px-2.5 py-1.5 rounded-[10px] text-xs font-semibold transition ${
                stockFilter === 'low'
                  ? 'bg-red-600 text-white'
                  : lowStockItems.length > 0
                    ? 'text-red-700 hover:bg-red-50'
                    : 'text-[#526066] hover:bg-[#eff6ff]'
              }`}
            >
              Low Stock ({lowStockItems.length})
            </button>
          </div>
          <div className="relative flex-1 min-w-[180px]">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" aria-hidden />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search ingredients..."
              aria-label="Search ingredients"
              className="w-full pl-10 pr-4 py-2.5 text-sm ring-1 ring-gray-200 rounded-2xl bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 shadow-inner"
            />
          </div>
          <label className="flex items-center gap-1.5 text-[11px] font-bold text-gray-600">
            Default warn below
            <input
              type="number"
              min={0}
              step="1"
              value={threshold ?? String(savedThreshold)}
              onChange={(e) => setThreshold(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && commitThreshold()}
              onBlur={() => threshold !== null && commitThreshold()}
              aria-label="Low stock threshold"
              className="w-16 p-1.5 text-xs ring-1 ring-gray-200 rounded-lg text-center focus:outline-none focus:ring-2 focus:ring-amber-500"
            />
          </label>
          <button
            type="button"
            onClick={exportCsv}
            className="px-3 py-2 text-xs font-bold rounded-xl bg-white text-gray-700 ring-1 ring-gray-200 hover:bg-gray-50 flex items-center gap-1.5"
            title="Download all ingredients as a spreadsheet"
          >
            <Download className="w-3.5 h-3.5" aria-hidden /> CSV
          </button>
        </div>

        {filtered.length === 0 ? (
          <p className="text-gray-500 text-xs text-center py-6">
            {search.trim()
              ? `No ingredients match "${search.trim()}".`
              : stockFilter === 'low'
                ? `All inventory items are stocked (${savedThreshold} or more).`
                : 'No raw inventory found.'}
          </p>
        ) : (
          <div className="space-y-2 max-h-[48vh] overflow-y-auto custom-scrollbar pr-1">
            {filtered.map((item) => {
              const patch = editing[item.id] || {};
              const alertLevel = getStockAlertLevel(item, savedThreshold);
              const effectiveLimit = getEffectiveLowStockThreshold(item, savedThreshold);
              const low = alertLevel !== 'ok';
              const field = (
                key: EditableField,
                labelText: string,
                type = 'text',
                step?: string,
                placeholder?: string,
              ) => (
                <label className="block min-w-0">
                  <span className="block text-[10px] font-bold text-gray-500 mb-0.5">{labelText}</span>
                  <input
                    type={type}
                    step={step}
                    min={type === 'number' ? 0 : undefined}
                    placeholder={placeholder}
                    value={String(patch[key] ?? item[key] ?? '')}
                    onChange={(e) => setEditing((current) => ({ ...current, [item.id]: { ...current[item.id], [key]: e.target.value } }))}
                    onKeyDown={(e) => e.key === 'Enter' && save(item)}
                    aria-label={`${item.name} ${key}`}
                    className="p-1.5 text-xs ring-1 ring-gray-200 rounded-lg bg-white w-full min-w-0 focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                </label>
              );
              return (
                <div
                  key={item.id}
                  className={`p-3 rounded-xl border shadow-sm flex flex-col sm:flex-row sm:items-end gap-2 ${
                    alertLevel === 'out'
                      ? 'bg-red-50/80 border-red-400'
                      : alertLevel === 'low'
                        ? 'bg-red-50/45 border-red-300'
                        : 'bg-white border-gray-200'
                  }`}
                >
                  <div className="flex-1 min-w-0 grid grid-cols-2 sm:grid-cols-5 gap-2">
                    {field('name', 'Name')}
                    {field('stock', 'Stock on hand', 'number', 'any')}
                    {field('unit', 'Unit')}
                    {field('cost', 'Cost / unit', 'number', 'any')}
                    {field('lowStockThreshold', 'Warn below', 'number', 'any', `Default (${formatCompactStockQty(savedThreshold)})`)}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {alertLevel === 'out' ? (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-red-600 text-white">
                        OUT OF STOCK
                      </span>
                    ) : low ? (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-800 border border-red-300">
                        LOW (&lt; {formatCompactStockQty(effectiveLimit)})
                      </span>
                    ) : (
                      <span className="text-[10px] font-bold text-gray-500">
                        {formatAmount((Number(item.stock) || 0) * (Number(item.cost) || 0))}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => save(item)}
                      className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold px-3 py-1.5 rounded-lg"
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => remove(item)}
                      aria-label={`Delete ${item.name}`}
                      className="bg-red-50 hover:bg-red-100 text-red-600 px-2 py-1.5 rounded-lg"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}
