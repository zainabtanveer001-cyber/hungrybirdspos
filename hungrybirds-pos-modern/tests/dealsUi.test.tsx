import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CartItem,
  Category,
  HeldOrder,
  InventoryItem,
  MenuItem,
  Recipe,
  Sale,
} from '../src/lib/db/types';

const fixtures = vi.hoisted(() => ({
  categories: [] as Category[],
  menu: [] as MenuItem[],
  heldOrders: [] as HeldOrder[],
  sales: [] as Sale[],
}));

vi.mock('../src/lib/useLive', () => ({
  useLive: (querier: () => unknown) => {
    const src = querier.toString();
    if (src.includes('.categories')) return fixtures.categories;
    if (src.includes('.menu')) return fixtures.menu;
    if (src.includes('.heldOrders')) return fixtures.heldOrders;
    if (src.includes('.sales')) return fixtures.sales;
    return [];
  },
}));

import { CartPanel } from '../src/components/CartPanel';
import { DealMakerSection } from '../src/components/DealMakerSection';
import { KitchenDisplayModal } from '../src/components/KitchenDisplayModal';
import { MenuGrid } from '../src/components/MenuGrid';
import { generateEscPosReceipt, receiptDocument, receiptLines } from '../src/lib/receipt';

const NOOP = () => {};

const DEAL_COMPONENTS = [
  { menuItemId: 'm_zinger', name: 'Zinger Burger', qty: 2 },
  { menuItemId: 'm_pizza_l', name: 'Tikka Pizza - Large', qty: 1 },
  { menuItemId: 'm_drink', name: '1.5L Drink', qty: 1 },
];

const DEAL_MENU_ITEM: MenuItem = {
  id: 'deal_family_1',
  categoryId: 'cat_deals',
  name: 'Family Deal 1',
  price: 2200,
  regularPrice: 2800,
  isDeal: true,
  dealItems: DEAL_COMPONENTS,
};

describe('Custom Deals UI (MenuGrid, CartPanel, KDS, Receipt/KOT, DealMakerSection)', () => {
  beforeEach(() => {
    fixtures.categories = [
      { id: 'cat_deals', name: 'Deals' },
      { id: 'cat_burgers', name: 'Burgers' },
    ];
    fixtures.menu = [
      DEAL_MENU_ITEM,
      { id: 'm_zinger', categoryId: 'cat_burgers', name: 'Zinger Burger', price: 600 },
      { id: 'm_pizza_l', categoryId: 'cat_burgers', name: 'Tikka Pizza - Large', price: 1400 },
      { id: 'm_drink', categoryId: 'cat_burgers', name: '1.5L Drink', price: 200 },
    ];
    fixtures.heldOrders = [];
    fixtures.sales = [];
  });

  it('renders Deal badge, included items summary, crossed-out regular price, and Save Rs pill on MenuGrid', () => {
    const html = renderToStaticMarkup(
      <MenuGrid onPick={NOOP} cartQtyByMenuId={{}} />,
    ).replace(/\u00a0/g, ' ');

    expect(html).toContain('Deal');
    expect(html).toContain('Family Deal 1');
    expect(html).toContain('2x Zinger Burger, 1x Tikka Pizza - Large, 1x 1.5L Drink');
    expect(html).toContain('Rs 2,200');
    expect(html).toContain('Rs 2,800');
    expect(html).toContain('Save Rs 600');
  });

  it('renders indented deal breakdown and discount-exclusion message on CartPanel', () => {
    const dealCartLine: CartItem = {
      id: 'deal_family_1',
      menuItemId: 'deal_family_1',
      name: 'Family Deal 1',
      price: 2200,
      qty: 1,
      categoryId: 'cat_deals',
      isDeal: true,
      dealItems: DEAL_COMPONENTS,
    };

    const html = renderToStaticMarkup(
      <CartPanel
        items={[dealCartLine]}
        role="CASHIER"
        charges={{
          orderType: 'DINE_IN',
          discountPercent: 10,
          deliveryCharge: 0,
          packingCharge: 0,
          taxPercent: 0,
          otherCharge: 0,
          loyaltyPoints: 0,
        }}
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

    expect(html).toContain('Family Deal 1');
    expect(html).toContain('Deal');
    expect(html).toContain('- 2x Zinger Burger');
    expect(html).toContain('- 1x Tikka Pizza - Large');
    expect(html).toContain('- 1x 1.5L Drink');
    expect(html).toContain('Deals are already discounted');
    expect(html).toContain('Rs 2,200');
  });

  it('multiplies deal component quantities by ordered deal qty on KitchenDisplayModal, KOT, and prints per-deal breakdown on customer receipt', () => {
    const twoDealsLine: CartItem = {
      id: 'deal_family_1',
      menuItemId: 'deal_family_1',
      name: 'Family Deal 1',
      price: 2200,
      qty: 2,
      categoryId: 'cat_deals',
      isDeal: true,
      dealItems: DEAL_COMPONENTS,
    };

    fixtures.heldOrders = [
      {
        id: 101,
        timestamp: new Date().toISOString(),
        serverUser: 'cashier',
        orderType: 'DINE_IN',
        tableNumber: 'T2',
        kitchenStatus: 'PREPARING',
        items: [twoDealsLine],
        subtotal: 4400,
        discountPercent: 0,
        discountAmount: 0,
        deliveryCharge: 0,
        packingCharge: 0,
        taxPercent: 0,
        taxAmount: 0,
        otherCharge: 0,
        total: 4400,
      },
    ];

    const kdsHtml = renderToStaticMarkup(
      <KitchenDisplayModal onClose={NOOP} notify={NOOP} />,
    );
    expect(kdsHtml).toContain('Family Deal 1');
    // 2 deals ordered -> KDS scales components: 2 * 2 = 4x Zinger Burger, 2 * 1 = 2x Pizza/Drink
    expect(kdsHtml).toContain('- 4x Zinger Burger');
    expect(kdsHtml).toContain('- 2x Tikka Pizza - Large');
    expect(kdsHtml).toContain('- 2x 1.5L Drink');

    const sale: Sale = {
      id: 88,
      timestamp: '2026-12-01T12:00:00.000Z',
      orderType: 'TAKEAWAY',
      serverUser: 'cashier',
      items: [twoDealsLine],
      subtotal: 4400,
      discountPercent: 0,
      discountAmount: 0,
      deliveryCharge: 0,
      packingCharge: 0,
      taxPercent: 0,
      taxAmount: 0,
      otherCharge: 0,
      total: 4400,
      payments: [{ method: 'Cash', amount: 4400 }],
      totalReceived: 4400,
      totalChange: 0,
    };

    const htmlReceipt = receiptDocument(sale, {
      connectionType: 'bluetooth',
      receiptFontSize: 'normal',
      paperWidth: '80mm',
      autoPrint: true,
      printKitchenTicket: true,
      printOrderDetails: true,
      printDeliveryDetails: true,
      printItemPrices: true,
      printTotals: true,
      printPayments: true,
      printFooter: true,
      dateFormat: 'locale',
      lanIp: '',
      lanPort: 9100,
      lanProtocol: 'http',
      serialBaudRate: 9600,
    });
    // KOT section (before ORDER RECEIPT) shows multiplied kitchen quantities
    const kotPart = htmlReceipt.slice(0, htmlReceipt.indexOf('ORDER RECEIPT'));
    expect(kotPart).toContain('- 4x Zinger Burger');
    // Customer bill section shows per-deal composition
    const customerPart = htmlReceipt.slice(htmlReceipt.indexOf('ORDER RECEIPT'));
    expect(customerPart).toContain('- 2x Zinger Burger');

    const textLines = receiptLines(sale);
    expect(textLines).toContain('  - 2x Zinger Burger');

    const escPosStr = new TextDecoder().decode(
      generateEscPosReceipt(sale, {
        connectionType: 'bluetooth',
        receiptFontSize: 'normal',
        paperWidth: '80mm',
        autoPrint: true,
        printKitchenTicket: true,
        printOrderDetails: true,
        printDeliveryDetails: true,
        printItemPrices: true,
        printTotals: true,
        printPayments: true,
        printFooter: true,
        dateFormat: 'locale',
        lanIp: '',
        lanPort: 9100,
        lanProtocol: 'http',
        serialBaudRate: 9600,
      }),
    );
    expect(escPosStr).toContain('- 4x Zinger Burger');
    expect(escPosStr).toContain('- 2x Zinger Burger');
  });

  it('renders saved deals list with live margin badge and DealMakerSection calculator labels', () => {
    const inventory: InventoryItem[] = [
      { id: 'inv_patty', name: 'Patty', stock: 20, unit: 'pcs', cost: 200 },
    ];
    const recipes: Recipe[] = [
      { id: 1, menuItemId: 'm_zinger', inventoryId: 'inv_patty', qtyRequired: 1 },
    ];

    const listHtml = renderToStaticMarkup(
      <DealMakerSection
        menu={fixtures.menu}
        categories={fixtures.categories}
        recipes={recipes}
        inventory={inventory}
        username="owner"
        notify={NOOP}
        onDeleteDeal={NOOP}
      />,
    ).replace(/\u00a0/g, ' ');

    expect(listHtml).toContain('Custom Deals / Combos (1)');
    expect(listHtml).toContain('Family Deal 1');
    expect(listHtml).toContain('Save Rs 600');
    expect(listHtml).toContain('Profit Rs 1,800');

    const editorHtml = renderToStaticMarkup(
      <DealMakerSection
        menu={fixtures.menu}
        categories={fixtures.categories}
        recipes={recipes}
        inventory={inventory}
        username="owner"
        notify={NOOP}
        initialDeal={DEAL_MENU_ITEM}
        onDeleteDeal={NOOP}
      />,
    ).replace(/\u00a0/g, ' ');

    expect(editorHtml).toContain('Live Cost &amp; Discount Calculator');
    expect(editorHtml).toContain('Normal Menu Total');
    expect(editorHtml).toContain('Ingredient Cost (COGS)');
    expect(editorHtml).toContain('Max Discount (Break-Even)');
    expect(editorHtml).toContain('Safe Max (25% margin)');
    expect(editorHtml).toContain('No recipe configured yet for:');
    expect(editorHtml).toContain('Tikka Pizza - Large, 1.5L Drink');
    expect(editorHtml).toContain('Rs 2,800');
    expect(editorHtml).toContain('Rs 400');
  });
});
