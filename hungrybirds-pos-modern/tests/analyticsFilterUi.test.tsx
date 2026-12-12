import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Category } from '../src/lib/db/types';
import type { ClosedShiftRecord } from '../src/lib/shift';

const fixtures = vi.hoisted(() => ({
  categories: [] as Category[],
  closedShifts: [] as ClosedShiftRecord[],
  shiftStart: '2026-12-12T12:00:00.000Z',
}));

vi.mock('../src/lib/useLive', () => ({
  useLive: (querier: () => unknown) => {
    const src = querier.toString();
    if (src.includes('.categories')) return fixtures.categories;
    if (src.includes('getClosedShiftReports')) return fixtures.closedShifts;
    if (src.includes('getShiftStart')) return fixtures.shiftStart;
    if (src.includes('getPnlForFilter')) {
      return {
        sales: 4200,
        cogs: 1500,
        grossProfit: 2700,
        expenses: 300,
        net: 2400,
        orderCount: 6,
        priceOverrides: { profit: 0, loss: 0, net: 0, adjustedLineCount: 0, adjustedOrderCount: 0 },
        windowLabel: 'Current Active Shift',
        windowDetail: 'Started 12 Dec, 5:00 PM',
        windowKind: 'current-shift',
        crossesMidnight: false,
      };
    }
    return undefined;
  },
}));

import { AnalyticsFilterBar } from '../src/components/AnalyticsFilterBar';
import { ProfitLossModal } from '../src/components/ProfitLossModal';
import { SalesAnalyticsModal } from '../src/components/SalesAnalyticsModal';

const NOOP = () => {};

describe('Day, Time Window & Shift Pickers UI across Analytics and P&L (Slice 55)', () => {
  beforeEach(() => {
    fixtures.categories = [{ id: 'cat_ff', name: 'Fast Food' }];
    fixtures.shiftStart = '2026-12-12T12:00:00.000Z';
    fixtures.closedShifts = [
      {
        id: 'SHIFT_1',
        startedAt: '2026-12-11T12:00:00.000Z',
        closedAt: '2026-12-11T22:00:00.000Z',
        closedBy: 'zainab',
        openingCash: 1000,
        expectedDrawerCash: 5000,
        countedCash: 5000,
        variance: 0,
        netCash: 4000,
        cardCollected: 0,
        onlineCollected: 0,
        totalSales: 4000,
        orderCount: 12,
      },
    ];
  });

  it('renders Shift dropdown, Day+Time overnight indicator, Range pickers, and Quick presets in AnalyticsFilterBar', () => {
    const shiftHtml = renderToStaticMarkup(
      <AnalyticsFilterBar
        filter={{ mode: 'shift', shiftId: 'CURRENT' }}
        onChange={NOOP}
        currentShiftStart={fixtures.shiftStart}
        closedShifts={fixtures.closedShifts}
      />,
    );
    expect(shiftHtml).toContain('By Shift');
    expect(shiftHtml).toContain('By Day');
    expect(shiftHtml).toContain('Date Range');
    expect(shiftHtml).toContain('Quick');
    expect(shiftHtml).toContain('aria-label="Select shift"');
    expect(shiftHtml).toContain('Current Active Shift');
    expect(shiftHtml).toContain('12 orders');
    expect(shiftHtml).toContain('1 archived shift');

    const dayOvernightHtml = renderToStaticMarkup(
      <AnalyticsFilterBar
        filter={{ mode: 'day', date: '2026-12-12', fromTime: '18:00', toTime: '03:00' }}
        onChange={NOOP}
        currentShiftStart={fixtures.shiftStart}
        closedShifts={fixtures.closedShifts}
      />,
    );
    expect(dayOvernightHtml).toContain('aria-label="Previous day"');
    expect(dayOvernightHtml).toContain('aria-label="Select day"');
    expect(dayOvernightHtml).toContain('aria-label="Next day"');
    expect(dayOvernightHtml).toContain('aria-label="Start time"');
    expect(dayOvernightHtml).toContain('aria-label="End time"');
    expect(dayOvernightHtml).toContain('Full day');
    expect(dayOvernightHtml).toContain('Crosses midnight (+1 day)');

    const rangeHtml = renderToStaticMarkup(
      <AnalyticsFilterBar
        filter={{ mode: 'range', startDate: '2026-12-01', endDate: '2026-12-12' }}
        onChange={NOOP}
        currentShiftStart={fixtures.shiftStart}
        closedShifts={fixtures.closedShifts}
      />,
    );
    expect(rangeHtml).toContain('aria-label="Report start date"');
    expect(rangeHtml).toContain('aria-label="Report end date"');

    const quickHtml = renderToStaticMarkup(
      <AnalyticsFilterBar
        filter={{ mode: 'quick', preset: 'yesterday' }}
        onChange={NOOP}
        currentShiftStart={fixtures.shiftStart}
        closedShifts={fixtures.closedShifts}
      />,
    );
    expect(quickHtml).toContain('Yesterday');
    expect(quickHtml).toContain('This week');
    expect(quickHtml).toContain('This month');
  });

  it('opens SalesAnalyticsModal on Current Active Shift by default with Selected View KPIs and Category filter', () => {
    const html = renderToStaticMarkup(<SalesAnalyticsModal onClose={NOOP} />);
    expect(html).toContain('Sales Analytics');
    expect(html).toContain('aria-label="Select shift"');
    expect(html).toContain('Current Active Shift');
    expect(html).toContain('aria-label="Selected period summary"');
    expect(html).toContain('Net Sales');
    expect(html).toContain('Avg Bill');
    expect(html).toContain('aria-label="Filter by category"');
    expect(html).toContain('Fast Food');
  });

  it('opens ProfitLossModal on Current Active Shift by default and displays active Viewing badge and P&L cards', () => {
    const html = renderToStaticMarkup(<ProfitLossModal onClose={NOOP} />).replaceAll('\u00a0', ' ');
    expect(html).toContain('Profit &amp; Loss');
    expect(html).toContain('aria-label="Select shift"');
    expect(html).toContain('Viewing:');
    expect(html).toContain('Current Active Shift');
    expect(html).toContain('Started 12 Dec, 5:00 PM');
    expect(html).toContain('Rs 4,200');
    expect(html).toContain('Rs 2,400');
    expect(html).toContain('6 orders');
  });
});
