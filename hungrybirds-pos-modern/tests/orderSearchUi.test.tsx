import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Customer, Sale } from '../src/lib/db/types';

const fixtures = vi.hoisted(() => ({
  sales: [] as Sale[],
  customers: [] as Customer[],
}));

vi.mock('../src/lib/useLive', () => ({
  useLive: (querier: () => unknown) => {
    const src = querier.toString();
    if (src.includes('.count()') || src.includes('activeSales')) return 0;
    if (src.includes('.sales')) return fixtures.sales;
    if (src.includes('.customers')) return fixtures.customers;
    if (src.includes('getClosedShiftReports')) return [];
    if (src.includes('getShiftStart')) return '2026-12-08T08:00:00.000Z';
    return [];
  },
}));

import { CustomersModal } from '../src/components/CustomersModal';
import { SalesHistoryModal } from '../src/components/SalesHistoryModal';
import { Sidebar } from '../src/components/Sidebar';

const NOOP = () => {};

describe('Order History Search, Customer CRM & Sidebar Navigation UI (Slice 42)', () => {
  beforeEach(() => {
    fixtures.sales = [
      {
        id: 5,
        localId: 104,
        orderNumber: 'HBR-104',
        shiftId: 'SHIFT_2025_01',
        timestamp: '2025-05-01T14:00:00.000Z',
        orderType: 'DELIVERY',
        serverUser: 'cashier',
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
        deliveryInfo: { name: 'Ahsan Sab', phone: '+92 309 2612601', address: 'Phase 5' },
      },
      {
        id: 6,
        localId: 105,
        orderNumber: 'HBR-105',
        timestamp: '2026-12-08T10:00:00.000Z',
        orderType: 'TAKEAWAY',
        serverUser: 'owner',
        voided: true,
        voidedBy: 'owner',
        voidReason: 'VOIDED',
        items: [{ id: 'm2', menuItemId: 'm2', name: 'Fries', price: 300, qty: 1 }],
        subtotal: 300,
        discountPercent: 0,
        discountAmount: 0,
        deliveryCharge: 0,
        packingCharge: 0,
        taxPercent: 0,
        taxAmount: 0,
        otherCharge: 0,
        total: 300,
        payments: [{ method: 'Cash', amount: 300 }],
        totalReceived: 300,
        totalChange: 0,
        customer: { name: 'Usman', phone: '03001112233' },
      },
    ];
    fixtures.customers = [
      {
        id: '03092612601',
        phone: '03092612601',
        name: 'Ahsan Sab',
        totalOrders: 3,
        totalSpent: 2100,
        loyaltyPoints: 21,
        createdAt: '2025-01-01T10:00:00.000Z',
        updatedAt: '2026-12-08T10:00:00.000Z',
      },
    ];
  });

  it('renders search mode pills, cross-device HBR-N order number, and VOIDED badge in SalesHistoryModal', () => {
    const html = renderToStaticMarkup(
      <SalesHistoryModal role="OWNER" username="owner" onClose={NOOP} onReopen={NOOP} notify={NOOP} />,
    ).replace(/\u00a0/g, ' ');

    expect(html).toContain('aria-label="Search focus"');
    expect(html).toContain('Order #');
    expect(html).toContain('Customer Phone');
    expect(html).toContain('Show voided/edited');
    expect(html).toContain('Order #HBR-104');
    expect(html).toContain('(Local #5)');
    expect(html).toContain('Ahsan Sab');
    expect(html).toContain('+92 309 2612601');
    expect(html).toContain('Order #HBR-105');
    expect(html).toContain('VOIDED');
  });

  it('renders direct Order history & search entry in Sidebar', () => {
    const html = renderToStaticMarkup(
      <Sidebar
        role="OWNER"
        username="owner"
        open={false}
        onClose={NOOP}
        onSignOut={NOOP}
        onOpenHeldOrders={NOOP}
        onOpenDeliveries={NOOP}
        onOpenCustomers={NOOP}
        onOpenSalesHistory={NOOP}
        onOpenInventory={NOOP}
        onOpenSuppliers={NOOP}
        onOpenExpenses={NOOP}
        onOpenAnalytics={NOOP}
        onOpenPnl={NOOP}
        onOpenStaff={NOOP}
        onOpenOpeningCash={NOOP}
        onOpenShiftSummary={NOOP}
        onOpenBlindClose={NOOP}
        onOpenActivityLog={NOOP}
        onOpenPrinter={NOOP}
        onOpenAdmin={NOOP}
        onOpenOnlineOrders={NOOP}
      />,
    );

    expect(html).toContain('Order history &amp; search');
  });

  it('renders permanent Customer CRM placeholder and count cleanly', () => {
    const html = renderToStaticMarkup(<CustomersModal onClose={NOOP} username="owner" notify={NOOP} />);

    expect(html).toContain('Customer CRM');
    expect(html).toContain('Ahsan Sab');
    expect(html).toContain('03092612601');
    expect(html).toContain('1 customer saved permanently');
  });
});
