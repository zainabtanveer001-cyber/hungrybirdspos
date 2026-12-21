import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClosedShiftRecord, ShiftReport } from '../src/lib/shift';
import type { Customer, Sale } from '../src/lib/db/types';

const fixtures = vi.hoisted(() => ({
  closedShifts: [] as ClosedShiftRecord[],
  sales: [] as Sale[],
  customers: [] as Customer[],
  shiftReport: null as ShiftReport | null,
}));

vi.mock('../src/lib/useLive', () => ({
  useLive: (querier: () => unknown) => {
    const src = querier.toString();
    if (src.includes('buildShiftReport')) return fixtures.shiftReport;
    if (src.includes('getClosedShiftReports')) return fixtures.closedShifts;
    if (src.includes('getShiftStart')) return '2026-12-08T08:00:00.000Z';
    if (src.includes('.sales')) return fixtures.sales;
    if (src.includes('.customers')) return fixtures.customers;
    return [];
  },
}));

import { ClosedShiftDetailView } from '../src/components/ClosedShiftDetailView';
import { ClosedShiftEditForm } from '../src/components/ClosedShiftEditForm';
import { CustomersModal } from '../src/components/CustomersModal';
import { SalesHistoryModal } from '../src/components/SalesHistoryModal';
import { ShiftSummaryModal } from '../src/components/ShiftSummaryModal';

const NOOP = () => {};

function makeShift(idx: number): ClosedShiftRecord {
  return {
    id: `SHIFT_${idx}`,
    startedAt: `2026-11-${String((idx % 28) + 1).padStart(2, '0')}T08:00:00.000Z`,
    closedAt: `2026-11-${String((idx % 28) + 1).padStart(2, '0')}T18:00:00.000Z`,
    closedBy: `staff_${idx}`,
    role: 'MANAGER',
    openingCash: 1000,
    expectedDrawerCash: 2500,
    countedCash: 2500,
    variance: 0,
    netCash: 1500,
    cardCollected: 500,
    onlineCollected: 300,
    totalSales: 2300,
    orderCount: 4,
    netProfit: 1200,
    uniqueCustomerCount: 3,
  };
}

function makeSale(id: number): Sale {
  return {
    id,
    shiftId: id <= 5 ? 'SHIFT_1' : undefined,
    timestamp: `2026-12-08T10:${String(id % 60).padStart(2, '0')}:00.000Z`,
    orderType: 'DELIVERY',
    serverUser: 'owner',
    items: [{ id: 'm1', menuItemId: 'm1', name: 'Zinger Burger', price: 650, qty: 1 }],
    subtotal: 650,
    discountPercent: 0,
    discountAmount: 0,
    deliveryCharge: 50,
    packingCharge: 0,
    taxPercent: 0,
    taxAmount: 0,
    otherCharge: 0,
    total: 700,
    payments: [{ method: 'Cash', amount: 700 }],
    totalReceived: 700,
    totalChange: 0,
    deliveryInfo: { name: 'Ahsan Sab', phone: '0309 2612601', address: 'Phase 5' },
  };
}

describe('Permanent Shift Archive, Shift Detail, Customers CRM & Sales History UI', () => {
  beforeEach(() => {
    fixtures.closedShifts = Array.from({ length: 15 }, (_, i) => makeShift(i + 1));
    fixtures.sales = Array.from({ length: 25 }, (_, i) => makeSale(i + 1));
    fixtures.customers = [
      {
        id: '03092612601',
        phone: '03092612601',
        name: 'Ahsan Sab',
        totalOrders: 2,
        totalSpent: 1580,
        loyaltyPoints: 15,
        lastVisit: '2026-12-08T12:00:00.000Z',
        createdAt: '2026-12-07T12:00:00.000Z',
        updatedAt: '2026-12-08T12:00:00.000Z',
      },
    ];
    fixtures.shiftReport = {
      startedAt: '2026-12-08T08:00:00.000Z',
      openingCash: 1000,
      totalSales: 0,
      orderCount: 0,
      packingCharges: 0,
      tax: 0,
      otherCharges: 0,
      dineIn: 0,
      takeaway: 0,
      delivery: 0,
      categorySales: [],
      cashCollected: 0,
      changeGiven: 0,
      netCash: 0,
      cardCollected: 0,
      onlineCollected: 0,
      expectedDrawerCash: 1000,
      discountsByStaff: [],
      totalDiscounts: 0,
      discountedOrderCount: 0,
      priceOverrides: { profit: 0, loss: 0, net: 0, adjustedLineCount: 0, adjustedOrderCount: 0 },
      ingredients: [],
      consumedCost: 0,
      grossProfit: 0,
      shiftExpenses: 0,
      netProfit: 0,
    };
  });

  it('renders all 15 closed shifts without 12-item truncation alongside search and inspect buttons in ShiftSummaryModal', () => {
    const html = renderToStaticMarkup(
      <ShiftSummaryModal username="owner" role="OWNER" onClose={NOOP} notify={NOOP} onClosed={NOOP} />,
    ).replace(/\u00a0/g, ' ');

    expect(html).toContain('Permanent Closed Shifts Archive (15)');
    expect(html).toContain('aria-label="Filter closed shifts"');
    expect(html).toContain('staff_1');
    expect(html).toContain('staff_15');
  });

  it('displays actual shift opener in Opened by instead of viewer username', () => {
    if (fixtures.shiftReport) {
      fixtures.shiftReport.openedBy = 'cashier_ali';
    }
    const html = renderToStaticMarkup(
      <ShiftSummaryModal username="owner" role="OWNER" onClose={NOOP} notify={NOOP} onClosed={NOOP} />,
    ).replace(/\u00a0/g, ' ');

    expect(html).toContain('Opened by:');
    expect(html).toContain('cashier_ali');
    expect(html).not.toContain('Opened by:</strong><strong class="tabular-nums text-[#000000]">owner');
  });

  it('renders ClosedShiftDetailView tabs (Summary, Orders, Customers) and Export Shift CSV', () => {
    const shift = makeShift(1);
    const shiftSales = [makeSale(1), makeSale(2)];
    const html = renderToStaticMarkup(
      <ClosedShiftDetailView
        shift={shift}
        shiftOrders={shiftSales}
        menu={[]}
        categories={[]}
        username="owner"
        onBack={NOOP}
        notify={NOOP}
      />,
    ).replace(/\u00a0/g, ' ');

    expect(html).toContain('Back to Shift Summary');
    expect(html).toContain('Export Shift CSV');
    expect(html).toContain('Summary');
    expect(html).toContain('Orders (2)');
    expect(html).toContain('Customers (1)');
    expect(html).toContain('2 orders · 1 customer');
    expect(html).toContain('Net shift profit / (loss)');
  });

  it('renders Export CSV and permanent customer count in CustomersModal', () => {
    const html = renderToStaticMarkup(<CustomersModal onClose={NOOP} />).replace(/\u00a0/g, ' ');

    expect(html).toContain('Customer CRM');
    expect(html).toContain('Export CSV');
    expect(html).toContain('Ahsan Sab');
    expect(html).toContain('03092612601');
    expect(html).toContain('1 customer saved permanently');
  });

  it('renders Shift Filter selector and Load-more pagination in SalesHistoryModal', () => {
    const html = renderToStaticMarkup(
      <SalesHistoryModal role="OWNER" username="owner" onClose={NOOP} onReopen={NOOP} notify={NOOP} />,
    ).replace(/\u00a0/g, ' ');

    expect(html).toContain('aria-label="Filter orders by shift"');
    expect(html).toContain('All Shifts (25)');
    expect(html).toContain('Current Active Shift');
    expect(html).toContain('staff_1 (4)');
    expect(html).toContain('Showing <strong class="text-[#000000]">20</strong> of <strong class="text-[#000000]">25</strong> orders');
    expect(html).toContain('Load 5 more');
    expect(html).toContain('Show all (25)');
  });

  it('shows duplicate badge, Archived total, and Owner-only Edit/Delete buttons (hidden for MANAGER)', () => {
    const base = makeShift(1);
    fixtures.closedShifts = [
      base,
      { ...base, id: 'SHIFT_1_DUP', closedBy: 'owner' },
    ];

    const ownerHtml = renderToStaticMarkup(
      <ShiftSummaryModal username="owner" role="OWNER" onClose={NOOP} notify={NOOP} onClosed={NOOP} />,
    ).replace(/\u00a0/g, ' ');
    expect(ownerHtml).toContain('Archived total:');
    expect(ownerHtml).toContain('Rs 4,600');
    expect(ownerHtml).toContain('Possible duplicate');
    expect(ownerHtml).toContain('Edit shift closed by');
    expect(ownerHtml).toContain('Delete shift closed by');

    const managerHtml = renderToStaticMarkup(
      <ShiftSummaryModal username="manager1" role="MANAGER" onClose={NOOP} notify={NOOP} onClosed={NOOP} />,
    ).replace(/\u00a0/g, ' ');
    expect(managerHtml).toContain('Possible duplicate');
    expect(managerHtml).not.toContain('Edit shift closed by');
    expect(managerHtml).not.toContain('Delete shift closed by');

    const detailOwnerHtml = renderToStaticMarkup(
      <ClosedShiftDetailView
        shift={base}
        shiftOrders={[makeSale(1)]}
        menu={[]}
        categories={[]}
        username="owner"
        role="OWNER"
        isDuplicate
        onBack={NOOP}
        onEdit={NOOP}
        onDelete={async () => {}}
        notify={NOOP}
      />,
    );
    expect(detailOwnerHtml).toContain('Possible duplicate shift detected');
    expect(detailOwnerHtml).toContain('Edit Shift');
    expect(detailOwnerHtml).toContain('Delete Shift');

    const editFormHtml = renderToStaticMarkup(
      <ClosedShiftEditForm
        shift={base}
        allSales={[makeSale(1)]}
        onCancel={NOOP}
        onSave={async () => {}}
      />,
    ).replace(/\u00a0/g, ' ');
    expect(editFormHtml).toContain('Recalculate from orders');
    expect(editFormHtml).toContain('Total sales (Rs)');
    expect(editFormHtml).toContain('Order count');
    expect(editFormHtml).toContain('Net cash (Rs)');
    expect(editFormHtml).toContain('Card (Rs)');
    expect(editFormHtml).toContain('Online (Rs)');
    expect(editFormHtml).toContain('Opening cash (Rs)');
    expect(editFormHtml).toContain('Counted drawer cash (Rs)');
    expect(editFormHtml).toContain('Updated profit');
  });
});
