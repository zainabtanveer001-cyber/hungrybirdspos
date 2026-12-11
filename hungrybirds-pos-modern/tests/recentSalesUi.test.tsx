import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RecentSalesPanel } from '../src/components/RecentSalesPanel';
import type { Sale } from '../src/lib/db/types';

const NOOP = () => {};

const SAMPLE_SALES: Sale[] = [
  {
    id: 201,
    orderNumber: 'HBR-201',
    timestamp: '2026-12-12T04:10:00',
    orderType: 'DELIVERY',
    deliveryStatus: 'ACTIVE',
    onlineOrderId: 'online-55',
    serverUser: 'mianzeeshan319',
    deliveryInfo: {
      name: 'Ayesha Khan',
      phone: '03001234567',
      address: 'House 12, Model Town, Lahore',
    },
    items: [
      {
        id: 'zinger-1',
        menuItemId: 'zinger-1',
        name: 'Crispy Zinger Burger (Extra Cheese)',
        price: 700,
        originalPrice: 650,
        priceOverrideNote: 'Rush hour adjustment',
        qty: 2,
        modifiers: [{ group: 'Extras', name: 'Extra Cheese', price: 100 }],
        note: 'Extra spicy',
      },
      {
        id: 'deal-2',
        menuItemId: 'deal-2',
        name: 'Family Platter Deal',
        price: 1800,
        qty: 1,
        isDeal: true,
        dealItems: [
          { menuItemId: 'k1', name: 'Chicken Karahi Half', qty: 1 },
          { menuItemId: 'n1', name: 'Rogni Nan', qty: 4 },
        ],
      },
    ],
    subtotal: 3200,
    discountPercent: 0,
    discountAmount: 100,
    deliveryCharge: 150,
    packingCharge: 0,
    taxPercent: 0,
    taxAmount: 0,
    otherCharge: 0,
    total: 3250,
    refundedAmount: 250,
    refundStatus: 'PARTIAL',
    refunds: [
      {
        timestamp: '2026-12-12T04:18:00',
        by: 'mianzeeshan319',
        reason: 'Missing sauce cup',
        amount: 250,
        method: 'Cash',
        items: [],
      },
    ],
    payments: [
      { method: 'Cash', amount: 1250, cashGiven: 1500, change: 250 },
      { method: 'Online', amount: 2000 },
    ],
    totalReceived: 3500,
    totalChange: 250,
  },
  {
    id: 202,
    orderNumber: 'HBR-202',
    timestamp: '2026-12-12T03:45:00',
    orderType: 'DINE_IN',
    tableNumber: 'T3',
    serverUser: 'waiter1',
    items: [
      { id: 'c1', menuItemId: 'c1', name: 'Chicken Tikka', price: 420, qty: 1 },
    ],
    subtotal: 420,
    discountPercent: 0,
    discountAmount: 0,
    deliveryCharge: 0,
    packingCharge: 0,
    taxPercent: 0,
    taxAmount: 0,
    otherCharge: 0,
    total: 420,
    payments: [{ method: 'Cash', amount: 420 }],
    totalReceived: 420,
    totalChange: 0,
  },
];

describe('RecentSalesPanel SSR rendering and RBAC visibility', () => {
  it('renders filter pills, rich at-a-glance order cards, and Owner totals + Instant Price + Edit button', () => {
    const html = renderToStaticMarkup(
      <RecentSalesPanel
        role="OWNER"
        sales={SAMPLE_SALES}
        onManage={NOOP}
        onReprint={NOOP}
        onShare={NOOP}
        onEdit={NOOP}
      />,
    ).replaceAll('\u00a0', ' ');

    expect(html).toContain('Recent Sales');
    expect(html).toContain('2 latest');
    expect(html).toContain('All (2)');
    expect(html).toContain('Dine In (1)');
    expect(html).toContain('Takeaway (0)');
    expect(html).toContain('Delivery (1)');

    expect(html).toContain('#HBR-201');
    expect(html).toContain('Website');
    expect(html).toContain('Out for Delivery');
    expect(html).toContain('Split (Cash + Online)');
    expect(html).toContain('2× Crispy Zinger Burger, 1× Family Platter Deal');
    expect(html).toContain('Ayesha Khan · 03001234567');
    expect(html).toContain('By: mianzeeshan319');
    expect(html).toContain('Price +Rs 100');
    expect(html).toContain('Rs 3,000');

    expect(html).toContain('#HBR-202');
    expect(html).toContain('Dine In · T3');
    expect(html).toContain('Walk-in customer');
    expect(html).toContain('Share');
    expect(html).toContain('Reprint');
    expect(html).toContain('title="Re-open into the cart for editing"');
    expect(html).toContain('Details');
  });

  it('renders full expanded breakdown for Owner including items, extras, deals, charges, split payment, and instant price note', () => {
    const html = renderToStaticMarkup(
      <RecentSalesPanel
        role="OWNER"
        sales={SAMPLE_SALES}
        initialExpandedId={201}
        onManage={NOOP}
        onReprint={NOOP}
        onShare={NOOP}
      />,
    ).replaceAll('\u00a0', ' ');

    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('Order Items (3)');
    expect(html).toContain('2× Crispy Zinger Burger');
    expect(html).toContain('+ Extra Cheese');
    expect(html).toContain('Note: Extra spicy');
    expect(html).toContain('Includes: 1x Chicken Karahi Half, 4x Rogni Nan');
    expect(html).toContain('House 12, Model Town, Lahore');
    expect(html).toContain('Delivery Fee');
    expect(html).toContain('Rs 150');
    expect(html).toContain('Received Rs 1,500 · Change Rs 250');
    expect(html).toContain('Missing sauce cup');
    expect(html).toContain('Rush hour adjustment');
    expect(html).toContain('Profit +Rs 100');
  });

  it('hides every rupee figure from Cashier and Waiter across both summary and expanded views (Blind Cash Close)', () => {
    for (const blindRole of ['CASHIER', 'WAITER'] as const) {
      const html = renderToStaticMarkup(
        <RecentSalesPanel
          role={blindRole}
          sales={SAMPLE_SALES}
          initialExpandedId={201}
          onManage={NOOP}
          onReprint={NOOP}
          onShare={NOOP}
          onEdit={NOOP}
        />,
      ).replaceAll('\u00a0', ' ');

      expect(html).toContain('#HBR-201');
      expect(html).toContain('2× Crispy Zinger Burger');
      expect(html).toContain('+ Extra Cheese');
      expect(html).toContain('Includes: 1x Chicken Karahi Half, 4x Rogni Nan');
      expect(html).toContain('Ayesha Khan · 03001234567');
      expect(html).toContain('By: mianzeeshan319');
      expect(html).toContain('Paid via:');
      expect(html).toContain('Split (Cash + Online)');
      expect(html).toContain('Discounted');
      expect(html).toContain('Partial Refund');
      expect(html).toContain('Amounts hidden (Blind Cash Close)');
      expect(html).not.toContain('Re-open into the cart for editing');

      expect(html).not.toContain('Rs');
      expect(html).not.toContain('3,000');
      expect(html).not.toContain('3,250');
      expect(html).not.toContain('1,500');
      expect(html).not.toContain('Rush hour adjustment');
    }
  });

  it('allows Manager to view rupee totals and Edit action while keeping Owner-only instant-price variance and notes hidden', () => {
    const html = renderToStaticMarkup(
      <RecentSalesPanel
        role="MANAGER"
        sales={SAMPLE_SALES}
        initialExpandedId={201}
        onManage={NOOP}
        onReprint={NOOP}
        onShare={NOOP}
        onEdit={NOOP}
      />,
    ).replaceAll('\u00a0', ' ');

    expect(html).toContain('Rs 3,000');
    expect(html).toContain('Subtotal');
    expect(html).toContain('Received Rs 1,500 · Change Rs 250');
    expect(html).toContain('title="Re-open into the cart for editing"');
    expect(html).not.toContain('Price +Rs 100');
    expect(html).not.toContain('Profit +Rs 100');
    expect(html).not.toContain('Rush hour adjustment');
  });

  it('hides Edit on fully refunded orders and renders inline cart-overwrite confirmation when cart has items', () => {
    const refundedSale: Sale = {
      ...SAMPLE_SALES[1],
      refundStatus: 'FULL',
      refundedAmount: 420,
    };
    const html = renderToStaticMarkup(
      <RecentSalesPanel
        role="OWNER"
        sales={[SAMPLE_SALES[0], refundedSale]}
        hasCartItems
        initialConfirmEditId={201}
        onManage={NOOP}
        onReprint={NOOP}
        onShare={NOOP}
        onEdit={NOOP}
      />,
    ).replaceAll('\u00a0', ' ');

    const editMatches = html.match(/Re-open into the cart for editing/g) ?? [];
    expect(editMatches).toHaveLength(1);
    expect(html).toContain('Your cart is not empty. Overwrite it with Order #HBR-201?');
    expect(html).toContain('Overwrite &amp; Edit');
  });
});
