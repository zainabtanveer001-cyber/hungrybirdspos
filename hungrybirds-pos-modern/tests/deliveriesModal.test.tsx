import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Delivery, OnlineOrder, Sale } from '../src/lib/db/types';

const fixtures = vi.hoisted(() => ({
  deliveries: [] as Delivery[],
  sales: [] as Sale[],
  onlineOrders: [] as OnlineOrder[],
}));

vi.mock('../src/lib/useLive', () => ({
  useLive: (querier: () => unknown) => {
    const src = querier.toString();
    if (src.includes('.deliveries')) return fixtures.deliveries;
    if (src.includes('.sales')) return fixtures.sales;
    if (src.includes('.onlineOrders')) return fixtures.onlineOrders;
    return [];
  },
}));

import { DeliveriesModal } from '../src/components/DeliveriesModal';

describe('DeliveriesModal card display', () => {
  beforeEach(() => {
    fixtures.deliveries = [];
    fixtures.sales = [];
    fixtures.onlineOrders = [];
  });

  it('renders resolved order total, delivery charge breakdown, and website status badge for new and legacy deliveries', () => {
    fixtures.sales = [
      {
        id: 12,
        timestamp: '2026-11-29T09:00:00.000Z',
        orderType: 'DELIVERY',
        serverUser: 'cashier',
        items: [{ id: 'm1', menuItemId: 'm1', name: 'Grilled Fish', price: 1850, qty: 1 }],
        subtotal: 1850,
        discountPercent: 0,
        discountAmount: 0,
        deliveryCharge: 0,
        packingCharge: 0,
        taxPercent: 0,
        taxAmount: 0,
        otherCharge: 0,
        total: 1850,
        payments: [{ method: 'Cash', amount: 1850 }],
        totalReceived: 1850,
        totalChange: 0,
        onlineOrderId: 'CLOUD_ORD_2',
      },
    ];

    fixtures.onlineOrders = [
      {
        id: 1,
        cloudId: 'CLOUD_ORD_1',
        createdAt: '2026-11-29T10:00:00.000Z',
        customer: { name: 'Ayesha', phone: '03001112233', address: 'Model Town' },
        orderType: 'DELIVERY',
        items: [
          { id: 'm1', menuItemId: 'm1', name: 'Zinger', price: 650, qty: 2 },
          { id: 'm2', menuItemId: 'm2', name: 'Fries', price: 350, qty: 1 },
        ],
        deliveryCharge: 150,
        total: 2450,
        status: 'OUT_FOR_DELIVERY',
        saleId: 20,
      },
      {
        id: 2,
        cloudId: 'CLOUD_ORD_2',
        createdAt: '2026-11-29T09:00:00.000Z',
        customer: { name: 'Bilal', phone: '03004445566', address: 'Gulberg III' },
        orderType: 'DELIVERY',
        items: [{ id: 'm1', menuItemId: 'm1', name: 'Grilled Fish', price: 1850, qty: 1 }],
        total: 1850,
        status: 'PREPARING',
        saleId: 12,
      },
    ];

    fixtures.deliveries = [
      {
        id: 101,
        saleId: 20,
        orderTotal: 2450,
        onlineOrderCloudId: 'CLOUD_ORD_1',
        customerName: 'Ayesha',
        customerPhone: '03001112233',
        customerAddress: 'Model Town',
        deliveryCharge: 150,
        assignedTo: 'Rider One',
        status: 'ACTIVE',
        createdAt: '2026-11-29T10:05:00.000Z',
      },
      {
        id: 102,
        saleId: 12,
        customerName: 'Bilal',
        customerPhone: '03004445566',
        customerAddress: 'Gulberg III',
        deliveryCharge: 0,
        status: 'PENDING',
        createdAt: '2026-11-29T09:05:00.000Z',
      },
    ];

    const html = renderToStaticMarkup(
      <DeliveriesModal username="owner" onClose={() => {}} notify={() => {}} />,
    ).replace(/\u00a0/g, ' ');

    expect(html).toContain('Order Total');
    expect(html).toContain('Rs 2,450');
    expect(html).toContain('Incl. delivery Rs 150');
    expect(html).toContain('Website · Out for delivery');
    expect(html).toContain('2 items');
    expect(html).toContain('Rider: Rider One');

    expect(html).toContain('Rs 1,850');
    expect(html).toContain('Free delivery');
    expect(html).toContain('Website · Preparing');
    expect(html).toContain('1 item');
    expect(html).toContain('Assign &amp; Start');
  });

  it('renders KPI strip, search/filter tabs, COD/Prepaid badges, overdue timers, quick actions, ETA chips, and Owner-only Delete', () => {
    const nowMs = Date.parse('2026-12-22T11:00:00.000Z');
    fixtures.sales = [
      {
        id: 201,
        timestamp: '2026-12-22T10:00:00.000Z',
        orderType: 'DELIVERY',
        serverUser: 'cashier',
        items: [
          { id: '1', menuItemId: '1', name: 'Zinger', price: 650, qty: 2 },
          { id: '2', menuItemId: '2', name: 'Fries', price: 350, qty: 1 },
          { id: '3', menuItemId: '3', name: 'Pepsi', price: 200, qty: 1 },
          { id: '4', menuItemId: '4', name: 'Garlic Mayo', price: 100, qty: 1 },
        ],
        subtotal: 1950,
        discountPercent: 0,
        discountAmount: 0,
        deliveryCharge: 100,
        packingCharge: 0,
        taxPercent: 0,
        taxAmount: 0,
        otherCharge: 0,
        total: 2050,
        payments: [{ method: 'Cash', amount: 2050 }],
        totalReceived: 2050,
        totalChange: 0,
      },
      {
        id: 202,
        timestamp: '2026-12-22T10:40:00.000Z',
        orderType: 'DELIVERY',
        serverUser: 'cashier',
        items: [{ id: '1', menuItemId: '1', name: 'Karahi', price: 2400, qty: 1 }],
        subtotal: 2400,
        discountPercent: 0,
        discountAmount: 0,
        deliveryCharge: 0,
        packingCharge: 0,
        taxPercent: 0,
        taxAmount: 0,
        otherCharge: 0,
        total: 2400,
        payments: [{ method: 'Online', amount: 2400 }],
        totalReceived: 2400,
        totalChange: 0,
      },
    ];
    fixtures.deliveries = [
      {
        id: 201,
        saleId: 201,
        orderTotal: 2050,
        customerName: 'Hamza',
        customerPhone: '03001234567',
        customerAddress: 'Block H, Johar Town',
        deliveryCharge: 100,
        deliveryNote: 'Ring bell twice',
        status: 'ACTIVE',
        assignedTo: 'Kamran',
        eta: '25 mins',
        createdAt: '2026-12-22T10:00:00.000Z',
        pickedAt: '2026-12-22T10:10:00.000Z',
      },
      {
        id: 202,
        saleId: 202,
        orderTotal: 2400,
        customerName: 'Zara',
        customerPhone: '03219876543',
        customerAddress: 'Model Town Link Rd',
        deliveryCharge: 0,
        status: 'PENDING',
        createdAt: '2026-12-22T10:35:00.000Z',
      },
      {
        id: 203,
        saleId: 203,
        orderTotal: 1500,
        customerName: 'Umar',
        customerPhone: '03331112233',
        customerAddress: 'DHA Phase 2',
        deliveryCharge: 50,
        status: 'COMPLETED',
        codCollected: true,
        createdAt: '2026-12-22T09:00:00.000Z',
        completedAt: '2026-12-22T09:30:00.000Z',
      },
    ];

    const ownerHtml = renderToStaticMarkup(
      <DeliveriesModal username="owner" role="OWNER" nowMsOverride={nowMs} onClose={() => {}} notify={() => {}} />,
    ).replace(/\u00a0/g, ' ');

    expect(ownerHtml).not.toContain('COD Pending');
    expect(ownerHtml).not.toContain('Delivery Sales');
    expect(ownerHtml).not.toContain('Rs 5,950');
    expect(ownerHtml).toContain('aria-label="Search deliveries"');
    expect(ownerHtml).toContain('Current Shift');
    expect(ownerHtml).toContain('Today');
    expect(ownerHtml).toContain('COD · Collect Rs 2,050');
    expect(ownerHtml).toContain('Prepaid (Online)');
    expect(ownerHtml).toContain('COD Collected · Rs 1,500');
    expect(ownerHtml).toContain('1h · ETA Exceeded');
    expect(ownerHtml).toContain('25m · Delayed');
    expect(ownerHtml).toContain('Ring bell twice');
    expect(ownerHtml).toContain('+1 more');
    expect(ownerHtml).toContain('Call');
    expect(ownerHtml).toContain('Share PNG');
    expect(ownerHtml).toContain('Reprint');
    expect(ownerHtml).toContain('Copy Address');
    expect(ownerHtml).toContain('Maps');
    expect(ownerHtml).toContain('Details');
    expect(ownerHtml).toContain('Mark Cash Collected');
    expect(ownerHtml).toContain('15m');
    expect(ownerHtml).toContain('25m');
    expect(ownerHtml).toContain('35m');
    expect(ownerHtml).toContain('45m');
    expect(ownerHtml).toContain('Delete');

    const cashierHtml = renderToStaticMarkup(
      <DeliveriesModal username="cashier1" role="CASHIER" nowMsOverride={nowMs} onClose={() => {}} notify={() => {}} />,
    ).replace(/\u00a0/g, ' ');

    expect(cashierHtml).not.toContain('COD Pending');
    expect(cashierHtml).not.toContain('Delivery Sales');
    expect(cashierHtml).not.toContain('>Delete<');
    expect(cashierHtml).not.toContain('Delete</button>');
  });

  it('paginates completed deliveries to 20 initially with Load more and Show all controls', () => {
    const nowMs = Date.parse('2026-12-22T12:00:00.000Z');
    fixtures.deliveries = Array.from({ length: 25 }, (_, i) => ({
      id: i + 1,
      saleId: 500 + i,
      orderTotal: 1000,
      customerName: `Cust_${i + 1}`,
      customerPhone: `0300111${String(i).padStart(4, '0')}`,
      customerAddress: `Street ${i + 1}`,
      deliveryCharge: 50,
      status: 'COMPLETED' as const,
      createdAt: `2026-12-22T08:${String(i).padStart(2, '0')}:00.000Z`,
      completedAt: `2026-12-22T08:${String(i + 20).padStart(2, '0')}:00.000Z`,
    }));

    const html = renderToStaticMarkup(
      <DeliveriesModal username="owner" role="OWNER" nowMsOverride={nowMs} onClose={() => {}} notify={() => {}} />,
    ).replace(/\u00a0/g, ' ');

    expect(html).toContain('Showing <strong class="text-[#000000]">20</strong> of <strong class="text-[#000000]">25</strong> completed deliveries');
    expect(html).toContain('Load 5 more');
    expect(html).toContain('Show all (25)');
    expect(html).toContain('Cust_25');
    expect(html).toContain('Cust_6');
    expect(html).not.toContain('Cust_5');
  });
});
