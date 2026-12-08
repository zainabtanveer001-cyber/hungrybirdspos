import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CartPanel } from '../src/components/CartPanel';
import { InstantPriceModal } from '../src/components/InstantPriceModal';
import { receiptDocument, receiptText } from '../src/lib/receipt';
import { DEFAULT_PRINTER_SETTINGS } from '../src/lib/printer';
import type { CartCharges } from '../src/lib/cart';
import type { CartItem, Sale } from '../src/lib/db/types';

const NOOP = () => {};

const CHARGES: CartCharges = {
  orderType: 'DINE_IN',
  discountPercent: 0,
  deliveryCharge: 0,
  packingCharge: 0,
  taxPercent: 0,
  otherCharge: 0,
  loyaltyPoints: 0,
};

const OVERRIDDEN_CART: CartItem[] = [
  {
    id: 'b1',
    menuItemId: 'b1',
    name: 'Zinger Burger',
    price: 550,
    originalPrice: 650,
    priceOverrideNote: 'VIP guest',
    priceOverrideBy: 'owner',
    qty: 2,
  },
  {
    id: 'd1',
    menuItemId: 'd1',
    name: 'Pepsi 500ml',
    price: 180,
    originalPrice: 130,
    priceOverrideBy: 'owner',
    qty: 1,
  },
];

describe('Owner Instant Price UI & clean customer receipts', () => {
  it('shows Instant Price button and variance badges ONLY for OWNER role, hiding completely for Manager, Cashier & Waiter', () => {
    const ownerHtml = renderToStaticMarkup(
      <CartPanel
        items={OVERRIDDEN_CART}
        role="OWNER"
        charges={CHARGES}
        customer={{}}
        loyaltyBalance={0}
        onChange={NOOP}
        onCustomerChange={NOOP}
        onQtyChange={NOOP}
        onRemove={NOOP}
        onInstantPrice={NOOP}
        onClear={NOOP}
        onCheckout={NOOP}
        onHold={NOOP}
        notify={NOOP}
      />,
    ).replace(/\u00a0/g, ' ');

    expect(ownerHtml).toContain('Instant Price');
    expect(ownerHtml).toContain('aria-label="Open Instant Price editor"');
    expect(ownerHtml).toContain('aria-label="Change instant price for Zinger Burger"');
    expect(ownerHtml).toContain('Was Rs 650');
    expect(ownerHtml).toContain('-Rs 200 loss');
    expect(ownerHtml).toContain('+Rs 50 profit');
    expect(ownerHtml).toContain('Instant Price Profit (above menu):');
    expect(ownerHtml).toContain('Instant Price Loss (below menu):');

    for (const nonOwnerRole of ['MANAGER', 'CASHIER', 'WAITER'] as const) {
      const html = renderToStaticMarkup(
        <CartPanel
          items={OVERRIDDEN_CART}
          role={nonOwnerRole}
          charges={CHARGES}
          customer={{}}
          loyaltyBalance={0}
          onChange={NOOP}
          onCustomerChange={NOOP}
          onQtyChange={NOOP}
          onRemove={NOOP}
          onClear={NOOP}
          onCheckout={NOOP}
          onHold={NOOP}
          notify={NOOP}
        />,
      ).replace(/\u00a0/g, ' ');

      expect(html).not.toContain('Instant Price');
      expect(html).not.toContain('Owner price control');
      expect(html).not.toContain('Was Rs 650');
    }
  });

  it('renders InstantPriceModal with live per-row +Profit / -Loss pills, Reset, and net variance summary', () => {
    const html = renderToStaticMarkup(
      <InstantPriceModal
        items={OVERRIDDEN_CART}
        focusLineId="b1"
        username="owner"
        onApply={NOOP}
        onClose={NOOP}
      />,
    ).replace(/\u00a0/g, ' ');

    expect(html).toContain('Instant Price Change (Owner)');
    expect(html).toContain('Current order only — menu and website prices stay unchanged.');
    expect(html).toContain('Original unit: Rs 650');
    expect(html).toContain('-Rs 200 Loss');
    expect(html).toContain('+Rs 50 Profit');
    expect(html).toContain('Reset price for Zinger Burger');
    expect(html).toContain('Reset All');
    expect(html).toContain('Apply Prices');
  });

  it('prints only the new final price cleanly on customer HTML & WhatsApp bills without exposing internal profit/loss or notes', () => {
    const sale: Sale = {
      id: 300,
      timestamp: '2026-12-08T17:00:00.000Z',
      orderType: 'TAKEAWAY',
      serverUser: 'owner',
      items: OVERRIDDEN_CART,
      subtotal: 1280,
      discountPercent: 0,
      discountAmount: 0,
      deliveryCharge: 0,
      packingCharge: 0,
      taxPercent: 0,
      taxAmount: 0,
      otherCharge: 0,
      total: 1280,
      payments: [{ method: 'Cash', amount: 1280 }],
      totalReceived: 1280,
      totalChange: 0,
    };

    const html = receiptDocument(sale, { ...DEFAULT_PRINTER_SETTINGS, showLogo: false });
    expect(html).toContain('550.00');
    expect(html).toContain('1,100.00');
    expect(html).not.toContain('VIP guest');
    expect(html).not.toContain('650.00');
    expect(html.toLowerCase()).not.toContain('loss');

    const wa = receiptText(sale, DEFAULT_PRINTER_SETTINGS);
    expect(wa).toContain('*Zinger Burger* × 2 — *Rs 1,100*');
    expect(wa).toContain('*Pepsi 500ml* × 1 — *Rs 180*');
    expect(wa).toContain('💰 *TOTAL: Rs 1,280*');
    expect(wa).not.toContain('VIP guest');
    expect(wa).not.toContain('650');
    expect(wa.toLowerCase()).not.toContain('loss');
    expect(wa.toLowerCase()).not.toContain('profit');
  });
});
