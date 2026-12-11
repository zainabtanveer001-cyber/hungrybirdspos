import { describe, expect, it } from 'vitest';
import type { Sale } from '../src/lib/db/types';
import {
  RECENT_SALES_LIMIT,
  buildRecentSaleSummary,
  filterRecentSales,
  summarizeRecentSalesHeader,
} from '../src/lib/recentSales';

const NOW = new Date('2026-12-12T04:30:00');

function sampleSales(): Sale[] {
  return [
    {
      id: 101,
      orderNumber: 'HBR-101',
      timestamp: '2026-12-12T04:15:00',
      orderType: 'DINE_IN',
      tableNumber: 'T4',
      serverUser: 'zainab',
      customer: { name: 'Ali Raza', phone: '0300-1112233' },
      items: [
        {
          id: '1',
          menuItemId: 'm1',
          name: 'Zinger Burger (Extra Cheese)',
          price: 650,
          qty: 2,
          modifiers: [{ group: 'Extras', name: 'Extra Cheese', price: 100 }],
          note: 'No mayo',
        },
        {
          id: '2',
          menuItemId: 'm2',
          name: 'Pepsi half litre',
          price: 130,
          qty: 1,
        },
        {
          id: '3',
          menuItemId: 'm3',
          name: 'Loaded Fries',
          price: 450,
          qty: 1,
        },
      ],
      subtotal: 1880,
      discountPercent: 10,
      discountAmount: 188,
      deliveryCharge: 0,
      packingCharge: 0,
      taxPercent: 0,
      taxAmount: 0,
      otherCharge: 0,
      total: 1692,
      payments: [{ method: 'Cash', amount: 1692, cashGiven: 2000, change: 308 }],
      totalReceived: 2000,
      totalChange: 308,
    },
    {
      id: 102,
      orderNumber: 'HBR-102',
      timestamp: '2026-12-11T22:00:00',
      orderType: 'DELIVERY',
      deliveryStatus: 'ACTIVE',
      onlineOrderId: 'web-order-99',
      serverUser: 'mianzeeshan319',
      deliveryInfo: {
        name: 'Ayesha Khan',
        phone: '03219876543',
        address: 'House 12, Street 4, Model Town, Lahore',
      },
      items: [
        {
          id: 'fish-1',
          menuItemId: 'fish-1',
          name: 'Grilled Fish',
          price: 2700,
          qty: 1,
          weightKg: 1.5,
          unitRate: 1800,
          originalPrice: 2500,
          priceOverrideNote: 'VIP weekend rate',
        },
        {
          id: 'deal-1',
          menuItemId: 'deal-1',
          name: 'BBQ Deal 1',
          price: 720,
          qty: 1,
          isDeal: true,
          dealItems: [
            { menuItemId: 'c1', name: 'Chicken Leg Pc', qty: 1 },
            { menuItemId: 'c2', name: 'Half Rogni Nan', qty: 2 },
          ],
        },
      ],
      subtotal: 3420,
      discountPercent: 0,
      discountAmount: 0,
      deliveryCharge: 150,
      packingCharge: 50,
      taxPercent: 0,
      taxAmount: 0,
      otherCharge: 0,
      total: 3620,
      refundedAmount: 200,
      refundStatus: 'PARTIAL',
      payments: [
        { method: 'Cash', amount: 1620, cashGiven: 2000, change: 380 },
        { method: 'Online', amount: 2000 },
      ],
      totalReceived: 4000,
      totalChange: 380,
    },
    {
      id: 103,
      orderNumber: 'HBR-103',
      timestamp: '2026-12-12T03:00:00',
      orderType: 'TAKEAWAY',
      serverUser: 'cashier1',
      items: [{ id: '4', menuItemId: 'm4', name: 'Chicken Shawarma', price: 320, qty: 1 }],
      subtotal: 320,
      discountPercent: 0,
      discountAmount: 0,
      deliveryCharge: 0,
      packingCharge: 0,
      taxPercent: 0,
      taxAmount: 0,
      otherCharge: 0,
      total: 320,
      payments: [{ method: 'Card', amount: 320 }],
      totalReceived: 320,
      totalChange: 0,
    },
    {
      id: 104,
      orderNumber: 'HBR-104',
      timestamp: '2026-12-12T02:00:00',
      orderType: 'TAKEAWAY',
      serverUser: 'cashier1',
      voided: true,
      items: [{ id: '5', menuItemId: 'm5', name: 'Deleted Order', price: 500, qty: 1 }],
      subtotal: 500,
      discountPercent: 0,
      discountAmount: 0,
      deliveryCharge: 0,
      packingCharge: 0,
      taxPercent: 0,
      taxAmount: 0,
      otherCharge: 0,
      total: 500,
      payments: [{ method: 'Cash', amount: 500 }],
      totalReceived: 500,
      totalChange: 0,
    },
  ];
}

describe('recentSales helpers', () => {
  it('filters by order type, excludes voided orders, and summarizes net revenue net of refunds', () => {
    const sales = sampleSales();
    expect(RECENT_SALES_LIMIT).toBe(15);

    const allHeader = summarizeRecentSalesHeader(sales, 'ALL');
    expect(allHeader.totalCount).toBe(3);
    expect(allHeader.visibleCount).toBe(3);
    expect(allHeader.countsByType).toEqual({
      ALL: 3,
      DINE_IN: 1,
      TAKEAWAY: 1,
      DELIVERY: 1,
    });
    // 1692 + (3620 - 200) + 320 = 5432
    expect(allHeader.visibleNetRevenue).toBe(5432);

    const deliveryOnly = filterRecentSales(sales, 'DELIVERY');
    expect(deliveryOnly.map((s) => s.id)).toEqual([102]);

    const takeawayHeader = summarizeRecentSalesHeader(sales, 'TAKEAWAY');
    expect(takeawayHeader.visibleCount).toBe(1);
    expect(takeawayHeader.visibleNetRevenue).toBe(320);
  });

  it('builds readable item previews, customer details, split payment labels, and deal/weighted breakdowns', () => {
    const [dineIn, delivery, takeaway] = sampleSales();

    const dineSummary = buildRecentSaleSummary(dineIn, 'OWNER', NOW);
    expect(dineSummary.orderNumber).toBe('HBR-101');
    expect(dineSummary.dateLabel).toBeUndefined();
    expect(dineSummary.orderTypeLabel).toBe('Dine In · T4');
    expect(dineSummary.itemsPreview).toBe('2× Zinger Burger, 1× Pepsi half litre +1 more');
    expect(dineSummary.totalQty).toBe(4);
    expect(dineSummary.customerName).toBe('Ali Raza');
    expect(dineSummary.customerPhone).toBe('03001112233');
    expect(dineSummary.paymentLabel).toBe('Cash');
    expect(dineSummary.hasDiscount).toBe(true);
    expect(dineSummary.lines[0].modifiers).toEqual(['Extra Cheese']);
    expect(dineSummary.lines[0].note).toBe('No mayo');

    const delSummary = buildRecentSaleSummary(delivery, 'OWNER', NOW);
    expect(delSummary.dateLabel).toBe('11 Dec');
    expect(delSummary.isWebsiteOrder).toBe(true);
    expect(delSummary.deliveryStatusLabel).toBe('Out for Delivery');
    expect(delSummary.paymentLabel).toBe('Split (Cash + Online)');
    expect(delSummary.isSplitPayment).toBe(true);
    expect(delSummary.netTotal).toBe(3420);
    expect(delSummary.itemsPreview).toBe('1.5kg Grilled Fish, 1× BBQ Deal 1');
    expect(delSummary.lines[0].weightLabel).toBe('1.5kg');
    expect(delSummary.lines[1].dealComponents).toEqual(['1x Chicken Leg Pc', '2x Half Rogni Nan']);

    const takeSummary = buildRecentSaleSummary(takeaway, 'OWNER', NOW);
    expect(takeSummary.customerName).toBe('');
    expect(takeSummary.customerPhone).toBe('');
    expect(takeSummary.paymentLabel).toBe('Card');
  });

  it('isolates Instant Price variance & notes strictly to OWNER and flags Blind Close roles', () => {
    const [, delivery] = sampleSales();

    const ownerView = buildRecentSaleSummary(delivery, 'OWNER', NOW);
    expect(ownerView.hideTotals).toBe(false);
    expect(ownerView.priceVariance).toEqual({
      profit: 200,
      loss: 0,
      net: 200,
      adjustedLineCount: 1,
    });
    expect(ownerView.lines[0].priceVariance).toEqual({
      originalUnit: 2500,
      currentUnit: 2700,
      totalDiff: 200,
      note: 'VIP weekend rate',
    });

    for (const nonOwner of ['MANAGER', 'CASHIER', 'WAITER'] as const) {
      const view = buildRecentSaleSummary(delivery, nonOwner, NOW);
      expect(view.priceVariance).toBeNull();
      expect(view.lines[0].priceVariance).toBeUndefined();
      expect(view.hideTotals).toBe(nonOwner === 'CASHIER' || nonOwner === 'WAITER');
    }
  });
});
