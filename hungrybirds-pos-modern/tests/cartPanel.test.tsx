import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CartPanel } from '../src/components/CartPanel';
import type { CartCharges } from '../src/lib/cart';
import type { CartItem, CustomerInfo } from '../src/lib/db/types';

const NOOP = () => {};

const DELIVERY_CHARGES: CartCharges = {
  orderType: 'DELIVERY',
  discountPercent: 0,
  deliveryCharge: 150,
  packingCharge: 0,
  taxPercent: 0,
  otherCharge: 0,
  loyaltyPoints: 0,
};

const WEBSITE_CUSTOMER: CustomerInfo = {
  name: 'Ayesha Khan',
  phone: '03001234567',
  address: 'House 12, Street 4, Model Town, Lahore',
};

const WEBSITE_ITEMS: CartItem[] = [
  { id: 'item-1', menuItemId: 'item-1', name: 'Crispy Zinger Burger', price: 650, qty: 2 },
  { id: 'item-2', menuItemId: 'item-2', name: 'Loaded Fries', price: 450, qty: 1 },
  { id: 'item-3', menuItemId: 'item-3', name: 'Chicken Strips (4 pcs)', price: 520, qty: 1 },
];

describe('CartPanel layout for loaded website delivery orders', () => {
  it('keeps Hold and Checkout & Print pinned in a shrink-0 footer while customer, delivery charge, and items scroll independently', () => {
    const html = renderToStaticMarkup(
      <CartPanel
        items={WEBSITE_ITEMS}
        role="OWNER"
        charges={DELIVERY_CHARGES}
        customer={WEBSITE_CUSTOMER}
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
    );

    expect(html).toContain('lg:max-h-[calc(100vh-5.75rem)] lg:overflow-hidden');
    expect(html).toContain('flex-1 min-h-0 lg:overflow-y-auto');
    expect(html).toContain('Delivery Info');
    expect(html).toContain('Delivery Charge (Rs)');
    expect(html).toContain('Crispy Zinger Burger');
    expect(html).toContain('Total Due');

    const footerStart = html.indexOf('border-t border-[#d4d4d8] bg-white shrink-0');
    expect(footerStart).toBeGreaterThan(-1);
    const footerHtml = html.slice(footerStart);
    expect(footerHtml).toContain('Hold');
    expect(footerHtml).toContain('Checkout &amp; Print');
    expect(footerHtml).not.toContain('disabled=""');
  });

  it('disables Hold and Checkout & Print when the cart is empty', () => {
    const html = renderToStaticMarkup(
      <CartPanel
        items={[]}
        role="CASHIER"
        charges={DELIVERY_CHARGES}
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
    );

    const disabledMatches = html.match(/disabled=""/g) ?? [];
    expect(disabledMatches.length).toBeGreaterThanOrEqual(2);
  });

  it('renders % / Rs discount toggle and displays flat rupee savings without (0%)', () => {
    const dealItem: CartItem = {
      id: 'deal-1',
      menuItemId: 'deal-1',
      name: 'Value Deal',
      price: 1200,
      qty: 1,
      isDeal: true,
    };
    const htmlRaw = renderToStaticMarkup(
      <CartPanel
        items={[...WEBSITE_ITEMS, dealItem]}
        role="CASHIER"
        charges={{
          ...DELIVERY_CHARGES,
          discountType: 'fixed',
          discountPercent: 0,
          discountFixedAmount: 150,
        }}
        customer={WEBSITE_CUSTOMER}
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
    );
    const html = htmlRaw.replaceAll('\u00a0', ' ');

    expect(html).toContain('role="group" aria-label="Discount type"');
    expect(html).toContain('aria-label="Discount amount in rupees"');
    expect(html).toContain('value="150"');
    expect(html).toMatch(/aria-pressed="false"[^>]*>%</);
    expect(html).toMatch(/aria-pressed="true"[^>]*>Rs</);
    expect(html).toContain('-Rs 150');
    expect(html).not.toContain('(0%)');
    expect(html).toContain('Deals excluded');
  });

  it('keeps Dine In, Takeaway, and Delivery on their own full-width pinned header row without clipping beside Clear', () => {
    const html = renderToStaticMarkup(
      <CartPanel
        items={WEBSITE_ITEMS}
        role="OWNER"
        charges={{ ...DELIVERY_CHARGES, orderType: 'DINE_IN', deliveryCharge: 0 }}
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
    );

    const headerEnd = html.indexOf('flex-1 min-h-0 lg:overflow-y-auto');
    expect(headerEnd).toBeGreaterThan(-1);
    const headerHtml = html.slice(0, headerEnd);

    expect(headerHtml).toContain('Current Order');
    expect(headerHtml).toContain('aria-label="Clear cart"');
    expect(headerHtml).toContain('role="group" aria-label="Order type" class="grid grid-cols-3 w-full');
    expect(headerHtml).not.toContain('sm:w-auto sm:flex');
    expect(headerHtml).not.toContain('sm:flex-row');
    expect(headerHtml).toContain('Dine In');
    expect(headerHtml).toContain('Takeaway');
    expect(headerHtml).toContain('Delivery');
  });

  it('renders an inline numeric quantity box between - and + for regular items while keeping weighted item weight chip', () => {
    const weightedItem: CartItem = {
      id: 'fish-1',
      menuItemId: 'fish-1',
      name: 'Grilled Fish (1.5 kg)',
      price: 2700,
      qty: 1,
      weightKg: 1.5,
      unitRate: 1800,
    };

    const html = renderToStaticMarkup(
      <CartPanel
        items={[WEBSITE_ITEMS[0], weightedItem]}
        role="CASHIER"
        charges={{ ...DELIVERY_CHARGES, orderType: 'DINE_IN', deliveryCharge: 0 }}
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
    );

    const decPos = html.indexOf('aria-label="Decrease Crispy Zinger Burger"');
    const inputPos = html.indexOf('aria-label="Quantity for Crispy Zinger Burger"');
    const incPos = html.indexOf('aria-label="Increase Crispy Zinger Burger"');
    expect(decPos).toBeGreaterThan(-1);
    expect(inputPos).toBeGreaterThan(decPos);
    expect(incPos).toBeGreaterThan(inputPos);

    const betweenBtns = html.slice(decPos, incPos);
    expect(betweenBtns).toContain('type="text"');
    expect(betweenBtns.toLowerCase()).toContain('inputmode="numeric"');
    expect(betweenBtns).toContain('pattern="[0-9]*"');
    expect(betweenBtns).toContain('value="2"');
    expect(html).toContain('aria-label="Edit weight for Grilled Fish (1.5 kg)"');
    expect(html).not.toContain('aria-label="Quantity for Grilled Fish (1.5 kg)"');
  });
});
