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
});
