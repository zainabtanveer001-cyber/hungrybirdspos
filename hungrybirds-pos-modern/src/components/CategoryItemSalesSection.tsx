import { useState } from 'react';
import { ChevronDown, ChevronRight, Download, Printer, Search, X } from 'lucide-react';
import {
  filterAndSortCategoryItems,
  formatItemSoldMetric,
} from '../lib/categoryAnalytics';
import type { CategoryItemSalesGroup, ItemSalesSortMode } from '../lib/categoryAnalytics';
import { datedFilename, downloadCsv } from '../lib/export';
import { formatAmount } from '../lib/format';
import {
  buildItemSalesCsvRows,
  buildItemSalesPrintHtml,
  printItemSalesReport,
} from '../lib/itemSalesReport';

const SORT_OPTIONS: Array<{ value: ItemSalesSortMode; label: string }> = [
  { value: 'qty', label: 'Qty Sold' },
  { value: 'revenue', label: 'Revenue' },
  { value: 'profit', label: 'Profit' },
  { value: 'name', label: 'A–Z' },
];

export function CategoryItemSalesSection({
  groups,
  windowLabel,
  windowDetail,
  activeCategoryName,
  defaultShowZeroSale = false,
  notify = () => {},
}: {
  groups: readonly CategoryItemSalesGroup[];
  windowLabel: string;
  windowDetail?: string;
  activeCategoryName?: string;
  defaultShowZeroSale?: boolean;
  notify?: (message: string) => void;
}) {
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<ItemSalesSortMode>('qty');
  const [showZeroSale, setShowZeroSale] = useState(defaultShowZeroSale);
  const [collapsedIds, setCollapsedIds] = useState<Record<string, boolean>>({});

  const visibleGroups = filterAndSortCategoryItems(groups, {
    query: search,
    showZeroSale,
    sortBy,
  });

  const totalVisibleDishes = visibleGroups.reduce((sum, g) => sum + g.items.length, 0);
  const totalVisibleUnits = visibleGroups.reduce(
    (sum, g) => sum + g.items.reduce((s, i) => s + i.unitsSold, 0),
    0,
  );
  const totalVisibleSales = visibleGroups.reduce(
    (sum, g) => sum + g.items.reduce((s, i) => s + i.netRevenue, 0),
    0,
  );
  const totalVisibleCost = visibleGroups.reduce(
    (sum, g) => sum + g.items.reduce((s, i) => s + i.totalCost, 0),
    0,
  );
  const totalVisibleProfit = totalVisibleSales - totalVisibleCost;
  const anyRecipes = visibleGroups.some((g) => g.items.some((i) => i.hasRecipeCost));

  const allCollapsed =
    visibleGroups.length > 0 && visibleGroups.every((g) => Boolean(collapsedIds[g.categoryId]));

  function toggleAllCollapsed() {
    if (allCollapsed) {
      setCollapsedIds({});
      return;
    }
    const next: Record<string, boolean> = {};
    for (const g of visibleGroups) next[g.categoryId] = true;
    setCollapsedIds(next);
  }

  function toggleCategory(catId: string) {
    setCollapsedIds((prev) => ({ ...prev, [catId]: !prev[catId] }));
  }

  function handleExportCsv() {
    if (visibleGroups.length === 0) {
      notify('No dish sales rows to export for the current filter.');
      return;
    }
    const { headers, rows } = buildItemSalesCsvRows(visibleGroups, windowLabel);
    downloadCsv(datedFilename('Item_Sales_Report'), headers, rows);
    notify(`Exported ${rows.length} dish ${rows.length === 1 ? 'row' : 'rows'} to CSV.`);
  }

  function handlePrintReport() {
    if (visibleGroups.length === 0) {
      notify('No dish sales rows to print for the current filter.');
      return;
    }
    const html = buildItemSalesPrintHtml({
      windowLabel,
      windowDetail,
      activeCategoryName,
      groups: visibleGroups,
      showZeroSale,
    });
    const opened = printItemSalesReport(html);
    if (!opened) {
      notify('Pop-up blocked — allow pop-ups in your browser to print the dish report.');
    }
  }

  return (
    <section
      aria-label="All Dishes Sold by Category"
      className="p-3.5 bg-white rounded-2xl border border-[#e0edff] space-y-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2.5">
        <div>
          <h4 className="text-xs font-bold uppercase tracking-wider text-[#273238]">
            All Dishes Sold by Category{activeCategoryName ? ` · ${activeCategoryName}` : ''}
          </h4>
          <p className="text-[11px] text-[#526066] tabular-nums">
            {totalVisibleDishes} {totalVisibleDishes === 1 ? 'dish' : 'dishes'} · {totalVisibleUnits} sold · Sales{' '}
            <strong className="text-[#000000]">{formatAmount(totalVisibleSales)}</strong>
            {anyRecipes ? (
              <>
                {' '}
                · Recipe Cost <strong className="text-[#273238]">{formatAmount(totalVisibleCost)}</strong> · Gross Profit{' '}
                <strong className={totalVisibleProfit < 0 ? 'text-red-700' : 'text-emerald-700'}>
                  {formatAmount(totalVisibleProfit)}
                </strong>
              </>
            ) : null}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {visibleGroups.length > 0 && (
            <>
              <button
                type="button"
                onClick={toggleAllCollapsed}
                className="px-2.5 min-h-8 text-xs font-semibold rounded-[8px] bg-[#f8fafd] text-[#273238] border border-[#e0edff] hover:border-[#2941e0] transition"
              >
                {allCollapsed ? 'Expand all' : 'Collapse all'}
              </button>
              <button
                type="button"
                onClick={handleExportCsv}
                className="px-2.5 min-h-8 text-xs font-semibold rounded-[8px] bg-white text-[#273238] border border-[#788991] hover:bg-[#eff6ff] hover:border-[#2941e0] inline-flex items-center gap-1.5 transition"
              >
                <Download className="w-3.5 h-3.5" aria-hidden /> All Items CSV
              </button>
              <button
                type="button"
                onClick={handlePrintReport}
                className="px-2.5 min-h-8 text-xs font-semibold rounded-[8px] bg-[#2941e0] hover:bg-[#1e33bd] text-white inline-flex items-center gap-1.5 transition"
              >
                <Printer className="w-3.5 h-3.5" aria-hidden /> Print Report
              </button>
            </>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[180px]">
          <Search className="w-3.5 h-3.5 text-[#526066] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search dish name..."
            aria-label="Search sold dishes"
            className="w-full h-9 pl-8 pr-8 rounded-[8px] border border-[#788991] bg-white text-xs text-[#000000] placeholder:text-[#616f75] focus:outline-none focus:ring-2 focus:ring-[#2941e0] focus:border-[#2941e0]"
          />
          {search && (
            <button
              type="button"
              aria-label="Clear dish search"
              onClick={() => setSearch('')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded flex items-center justify-center text-[#526066] hover:text-[#000000]"
            >
              <X className="w-3.5 h-3.5" aria-hidden />
            </button>
          )}
        </div>

        <div
          role="group"
          aria-label="Sort dishes by"
          className="inline-flex rounded-[8px] border border-[#e0edff] bg-[#eff6ff]/70 p-0.5 gap-0.5"
        >
          {SORT_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => setSortBy(opt.value)}
              aria-pressed={sortBy === opt.value}
              className={`px-2.5 h-8 rounded-[6px] text-xs font-semibold transition ${
                sortBy === opt.value
                  ? 'bg-[#2941e0] text-white'
                  : 'text-[#273238] hover:bg-white'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <label className="inline-flex items-center gap-1.5 px-2.5 h-9 rounded-[8px] border border-[#e0edff] bg-[#f8fafd] text-xs font-semibold text-[#273238] cursor-pointer select-none">
          <input
            type="checkbox"
            checked={showZeroSale}
            onChange={(e) => setShowZeroSale(e.target.checked)}
            className="accent-[#2941e0]"
          />
          <span>Show 0-sale items</span>
        </label>
      </div>

      {visibleGroups.length === 0 ? (
        <p className="py-6 text-center text-xs text-[#616f75]">
          {search
            ? `No dishes matching "${search}" in this period.`
            : showZeroSale
              ? 'No menu items or sales found in this period.'
              : 'No dishes sold in this period. Turn on "Show 0-sale items" to see menu recipes and costs.'}
        </p>
      ) : (
        <div className="space-y-3">
          {visibleGroups.map((group) => {
            const isCollapsed = Boolean(collapsedIds[group.categoryId]);
            const catSalesTotal = group.items.reduce((s, i) => s + i.netRevenue, 0);
            const catCostTotal = group.items.reduce((s, i) => s + i.totalCost, 0);
            const catProfitTotal = catSalesTotal - catCostTotal;
            const catUnitsTotal = group.items.reduce((s, i) => s + i.unitsSold, 0);
            const catHasRecipe = group.items.some((i) => i.hasRecipeCost);
            const missingSoldRecipes = group.items.filter((i) => i.unitsSold > 0 && !i.hasRecipeCost).length;

            return (
              <div
                key={group.categoryId}
                className="rounded-xl border border-[#e0edff] overflow-hidden bg-white"
              >
                <button
                  type="button"
                  onClick={() => toggleCategory(group.categoryId)}
                  aria-expanded={!isCollapsed}
                  className="w-full px-3.5 py-2.5 bg-[#eff6ff]/70 hover:bg-[#eff6ff] flex flex-wrap items-center justify-between gap-2 text-left transition"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {isCollapsed ? (
                      <ChevronRight className="w-4 h-4 text-[#2941e0] shrink-0" aria-hidden />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-[#2941e0] shrink-0" aria-hidden />
                    )}
                    <span className="font-bold text-xs sm:text-sm text-[#000000] truncate">
                      {group.categoryName}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-white border border-[#e0edff] text-[11px] font-semibold text-[#2941e0] tabular-nums">
                      {group.items.length} {group.items.length === 1 ? 'dish' : 'dishes'} · {catUnitsTotal} sold
                    </span>
                    {group.sharePercent > 0 && (
                      <span className="text-[11px] font-semibold text-[#526066] tabular-nums">
                        {group.sharePercent}% share
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-3 text-xs tabular-nums">
                    <span>
                      Sales: <strong className="text-[#000000]">{formatAmount(catSalesTotal)}</strong>
                    </span>
                    <span>
                      Cost:{' '}
                      {catHasRecipe ? (
                        <strong className="text-[#273238]">
                          {formatAmount(catCostTotal)}
                          {missingSoldRecipes > 0 ? (
                            <span className="text-[10px] font-normal text-amber-800 ml-1">
                              ({missingSoldRecipes} no recipe)
                            </span>
                          ) : null}
                        </strong>
                      ) : (
                        <span className="text-amber-800 font-medium">No recipes</span>
                      )}
                    </span>
                    {catHasRecipe && (
                      <span>
                        Profit:{' '}
                        <strong className={catProfitTotal < 0 ? 'text-red-700' : 'text-emerald-700'}>
                          {formatAmount(catProfitTotal)}
                        </strong>
                      </span>
                    )}
                  </div>
                </button>

                {!isCollapsed && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs border-collapse">
                      <thead>
                        <tr className="border-t border-b border-[#e0edff] bg-[#f8fafd] text-[10px] font-bold uppercase tracking-wider text-[#526066]">
                          <th className="py-2 px-3 text-left">Dish</th>
                          <th className="py-2 px-2.5 text-right whitespace-nowrap">Sold</th>
                          <th className="py-2 px-2.5 text-right whitespace-nowrap">Orders</th>
                          <th className="py-2 px-2.5 text-right whitespace-nowrap">Net Sales</th>
                          <th className="py-2 px-2.5 text-right whitespace-nowrap">Recipe Cost</th>
                          <th className="py-2 px-3 text-right whitespace-nowrap">Gross Profit</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {group.items.map((item) => {
                          const isZero = item.unitsSold === 0;
                          const perUnitLabel = `${formatAmount(item.unitCost)}/${item.isWeighted ? 'kg' : 'unit'}`;
                          return (
                            <tr
                              key={item.key}
                              className={isZero ? 'bg-gray-50/70 text-[#526066]' : 'hover:bg-[#f8fafd]'}
                            >
                              <td className="py-2 px-3">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className={`font-semibold ${isZero ? 'text-[#526066]' : 'text-[#000000]'}`}>
                                    {item.name}
                                  </span>
                                  {isZero && (
                                    <span className="px-1.5 py-0.5 rounded-full bg-gray-200 text-gray-700 text-[10px] font-semibold">
                                      0 sold
                                    </span>
                                  )}
                                </div>
                                {!isZero && (
                                  <div className="mt-1 flex items-center gap-2 max-w-[180px]">
                                    <div className="flex-1 h-1 rounded-full bg-[#e0edff] overflow-hidden">
                                      <div
                                        className="h-full rounded-full bg-[#2941e0]"
                                        style={{
                                          width: `${item.netRevenue > 0 ? Math.max(4, item.categorySharePercent) : 0}%`,
                                        }}
                                      />
                                    </div>
                                    <span className="text-[10px] text-[#526066] tabular-nums">
                                      {item.categorySharePercent}%
                                    </span>
                                  </div>
                                )}
                              </td>
                              <td className="py-2 px-2.5 text-right font-semibold text-[#2941e0] tabular-nums whitespace-nowrap">
                                {formatItemSoldMetric(item)}
                              </td>
                              <td className="py-2 px-2.5 text-right text-[#526066] tabular-nums whitespace-nowrap">
                                {item.orderCount}
                              </td>
                              <td className="py-2 px-2.5 text-right font-semibold text-[#000000] tabular-nums whitespace-nowrap">
                                {formatAmount(item.netRevenue)}
                              </td>
                              <td className="py-2 px-2.5 text-right tabular-nums whitespace-nowrap">
                                {item.hasRecipeCost ? (
                                  <div>
                                    <p className="font-semibold text-[#273238]">{formatAmount(item.totalCost)}</p>
                                    <p className="text-[10px] text-[#526066]">{perUnitLabel}</p>
                                  </div>
                                ) : (
                                  <span className="inline-flex px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800 text-[10px] font-semibold">
                                    No recipe
                                  </span>
                                )}
                              </td>
                              <td className="py-2 px-3 text-right tabular-nums whitespace-nowrap">
                                {item.hasRecipeCost ? (
                                  isZero ? (
                                    <span className="text-[#526066]">{formatAmount(0)}</span>
                                  ) : (
                                    <span
                                      className={`font-bold ${
                                        item.grossProfit < 0 ? 'text-red-700' : 'text-emerald-700'
                                      }`}
                                    >
                                      {formatAmount(item.grossProfit)}
                                    </span>
                                  )
                                ) : (
                                  <span className="text-[11px] text-[#616f75]" title="Add recipe ingredients to calculate item profit">
                                    —
                                  </span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
