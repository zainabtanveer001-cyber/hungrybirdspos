import { formatAmount } from './format';
import { formatItemSoldMetric } from './categoryAnalytics';
import type { CategoryItemSalesGroup } from './categoryAnalytics';

export function escapeReportHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function buildItemSalesCsvRows(
  groups: readonly CategoryItemSalesGroup[],
  windowLabel: string,
): { headers: string[]; rows: (string | number)[][] } {
  const headers = [
    'Category',
    'Dish',
    'Qty Sold',
    'Weight (kg)',
    'Orders',
    'Gross Revenue (Rs)',
    'Net Revenue (Rs)',
    'Unit Cost (Rs)',
    'Total Cost (Rs)',
    'Gross Profit (Rs)',
    'Recipe Status',
    'Category Share %',
    'Period',
  ];

  const rows: (string | number)[][] = [];
  for (const group of groups) {
    for (const item of group.items) {
      rows.push([
        group.categoryName,
        item.name,
        item.unitsSold,
        item.isWeighted ? item.totalWeightKg : 0,
        item.orderCount,
        item.grossRevenue.toFixed(2),
        item.netRevenue.toFixed(2),
        item.hasRecipeCost ? item.unitCost.toFixed(2) : '0.00',
        item.hasRecipeCost ? item.totalCost.toFixed(2) : '0.00',
        item.hasRecipeCost ? item.grossProfit.toFixed(2) : item.netRevenue.toFixed(2),
        item.hasRecipeCost ? 'Configured' : 'No recipe',
        `${item.categorySharePercent}%`,
        windowLabel,
      ]);
    }
  }

  return { headers, rows };
}

export function buildItemSalesPrintHtml({
  storeName = 'Hungry Birds',
  windowLabel,
  windowDetail,
  activeCategoryName,
  groups,
  showZeroSale = false,
}: {
  storeName?: string;
  windowLabel: string;
  windowDetail?: string;
  activeCategoryName?: string;
  groups: readonly CategoryItemSalesGroup[];
  showZeroSale?: boolean;
}): string {
  const totalSales = groups.reduce((sum, g) => sum + g.netRevenue, 0);
  const totalCost = groups.reduce((sum, g) => sum + g.totalCost, 0);
  const totalProfit = totalSales - totalCost;
  const totalUnits = groups.reduce((sum, g) => sum + g.unitsSold, 0);
  const totalDishes = groups.reduce((sum, g) => sum + g.items.length, 0);
  const generatedAt = new Date().toLocaleString();

  const categorySections = groups
    .map((group) => {
      const rowsHtml = group.items
        .map((item) => {
          const soldLabel = escapeReportHtml(formatItemSoldMetric(item));
          const costCell = item.hasRecipeCost
            ? `${escapeReportHtml(formatAmount(item.totalCost))} <span class="muted">(${escapeReportHtml(formatAmount(item.unitCost))}/${item.isWeighted ? 'kg' : 'unit'})</span>`
            : '<span class="muted">No recipe</span>';
          const profitCell = item.hasRecipeCost
            ? `<span class="${item.grossProfit < 0 ? 'loss' : 'profit'}">${escapeReportHtml(formatAmount(item.grossProfit))}</span>`
            : '<span class="muted">&mdash;</span>';
          return `
            <tr>
              <td>${escapeReportHtml(item.name)}${item.unitsSold === 0 ? ' <span class="zero-tag">0 sold</span>' : ''}</td>
              <td class="num">${soldLabel}</td>
              <td class="num">${item.orderCount}</td>
              <td class="num">${escapeReportHtml(formatAmount(item.netRevenue))}</td>
              <td class="num">${costCell}</td>
              <td class="num">${profitCell}</td>
              <td class="num">${item.categorySharePercent}%</td>
            </tr>
          `;
        })
        .join('');

      return `
        <section class="cat-block">
          <div class="cat-header">
            <h2>${escapeReportHtml(group.categoryName)} (${group.items.length} ${group.items.length === 1 ? 'dish' : 'dishes'})</h2>
            <div class="cat-totals">
              Sold: <strong>${group.unitsSold}</strong> · Sales: <strong>${escapeReportHtml(formatAmount(group.netRevenue))}</strong> · Cost: <strong>${escapeReportHtml(formatAmount(group.totalCost))}</strong> · Gross Profit: <strong>${escapeReportHtml(formatAmount(group.grossProfit))}</strong>
            </div>
          </div>
          <table>
            <thead>
              <tr>
                <th>Dish</th>
                <th class="num">Sold</th>
                <th class="num">Orders</th>
                <th class="num">Net Sales</th>
                <th class="num">Recipe Cost</th>
                <th class="num">Gross Profit</th>
                <th class="num">Share</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml}
            </tbody>
          </table>
        </section>
      `;
    })
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>${escapeReportHtml(storeName)} — Item Sales & Cost Report</title>
  <style>
    * { box-sizing: border-box; }
    body { font-family: system-ui, -apple-system, Segoe UI, sans-serif; color: #111827; margin: 20px; font-size: 12px; }
    header { border-bottom: 2px solid #1e3a8a; padding-bottom: 10px; margin-bottom: 14px; display: flex; justify-content: space-between; align-items: flex-end; gap: 12px; flex-wrap: wrap; }
    h1 { margin: 0; font-size: 18px; color: #0f172a; }
    .meta { color: #475569; font-size: 11px; margin-top: 3px; }
    .kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin-bottom: 16px; }
    .kpi { border: 1px solid #cbd5e1; border-radius: 8px; padding: 8px 10px; background: #f8fafc; }
    .kpi-label { font-size: 10px; text-transform: uppercase; color: #475569; font-weight: 700; }
    .kpi-val { font-size: 14px; font-weight: 700; margin-top: 2px; font-variant-numeric: tabular-nums; }
    .cat-block { margin-bottom: 16px; break-inside: avoid; }
    .cat-header { background: #eff6ff; border: 1px solid #bfdbfe; border-bottom: none; padding: 7px 10px; border-radius: 8px 8px 0 0; display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
    .cat-header h2 { margin: 0; font-size: 13px; color: #1e3a8a; }
    .cat-totals { font-size: 11px; color: #1e293b; font-variant-numeric: tabular-nums; }
    table { width: 100%; border-collapse: collapse; border: 1px solid #cbd5e1; }
    th, td { border-bottom: 1px solid #e2e8f0; padding: 6px 8px; text-align: left; font-variant-numeric: tabular-nums; }
    th { background: #f8fafc; font-size: 10px; text-transform: uppercase; color: #475569; }
    .num { text-align: right; white-space: nowrap; }
    .muted { color: #64748b; font-size: 10px; }
    .profit { color: #047857; font-weight: 600; }
    .loss { color: #dc2626; font-weight: 600; }
    .zero-tag { background: #f1f5f9; color: #475569; padding: 1px 5px; border-radius: 999px; font-size: 10px; }
    @media print { body { margin: 10px; } }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>${escapeReportHtml(storeName)} — All Dishes Sold &amp; Cost Report</h1>
      <div class="meta">
        Period: <strong>${escapeReportHtml(windowLabel)}</strong>${windowDetail ? ` (${escapeReportHtml(windowDetail)})` : ''}${activeCategoryName ? ` · Category: <strong>${escapeReportHtml(activeCategoryName)}</strong>` : ''}${showZeroSale ? ' · Includes 0-sale items' : ''}
      </div>
    </div>
    <div class="meta">Printed: ${escapeReportHtml(generatedAt)}</div>
  </header>
  <div class="kpis">
    <div class="kpi"><div class="kpi-label">Dishes · Units Sold</div><div class="kpi-val">${totalDishes} · ${totalUnits}</div></div>
    <div class="kpi"><div class="kpi-label">Net Item Sales</div><div class="kpi-val">${escapeReportHtml(formatAmount(totalSales))}</div></div>
    <div class="kpi"><div class="kpi-label">Total Recipe Cost</div><div class="kpi-val">${escapeReportHtml(formatAmount(totalCost))}</div></div>
    <div class="kpi"><div class="kpi-label">Gross Profit</div><div class="kpi-val">${escapeReportHtml(formatAmount(totalProfit))}</div></div>
  </div>
  ${categorySections || '<p>No dish sales recorded in this period.</p>'}
</body>
</html>`;
}

export function printItemSalesReport(html: string): boolean {
  if (typeof window === 'undefined') return false;
  const win = window.open('', '_blank', 'width=980,height=720');
  if (!win) return false;
  win.document.open();
  win.document.write(html);
  win.document.close();
  setTimeout(() => {
    try {
      win.focus();
      win.print();
    } catch {
      // ignore print dialog close cancellation
    }
  }, 120);
  return true;
}
