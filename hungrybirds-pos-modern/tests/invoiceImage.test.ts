import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildInvoiceFilename,
  buildInvoiceImageModel,
  closePendingWhatsAppTab,
  createPendingClipboardImageCopy,
  navigatePendingWhatsAppTab,
  openPendingWhatsAppTab,
  shareInvoiceImage,
  shouldAutoSendInvoiceImage,
} from '../src/lib/invoiceImage';
import type { RenderedInvoiceImage } from '../src/lib/invoiceImage';
import { DEFAULT_PRINTER_SETTINGS } from '../src/lib/printer';
import { buildWhatsAppChatOnlyUrl } from '../src/lib/receipt';
import type { Sale } from '../src/lib/db/types';

const deliverySale: Sale = {
  id: 88,
  localId: 88,
  orderNumber: 'HBR-88',
  timestamp: '2026-12-21T13:15:00.000Z',
  orderType: 'DELIVERY',
  serverUser: 'mianzeeshan319',
  items: [
    {
      id: 'm1_mod',
      menuItemId: 'm1',
      name: 'Zinger Burger (Extra Cheese)',
      price: 750,
      qty: 2,
      originalPrice: 650,
      priceOverrideNote: 'SECRET_OWNER_NOTE',
      priceOverrideBy: 'owner',
      modifiers: [{ groupId: 'g1', groupName: 'Extras', optionId: 'o1', name: 'Extra Cheese', price: 100 }],
      note: 'Less spicy',
    },
    {
      id: 'fish1',
      menuItemId: 'fish1',
      name: 'Grilled Fish',
      price: 2700,
      qty: 1,
      weightKg: 1.5,
      unitRate: 1800,
    },
    {
      id: 'deal1',
      menuItemId: 'deal1',
      name: 'BBQ Deal 1',
      price: 720,
      qty: 1,
      isDeal: true,
      dealItems: [
        { menuItemId: 'leg', name: 'Chicken Leg Pc', qty: 1 },
        { menuItemId: 'nan', name: 'Rogni Nan', qty: 2 },
      ],
    },
  ],
  subtotal: 4920,
  discountPercent: 0,
  discountAmount: 200,
  loyaltyRedeemPoints: 50,
  loyaltyDiscount: 50,
  deliveryCharge: 150,
  packingCharge: 30,
  taxPercent: 0,
  taxAmount: 0,
  otherCharge: 0,
  total: 4850,
  payments: [
    { method: 'Cash', amount: 3000, cashGiven: 3500, change: 500 },
    { method: 'Online', amount: 1850 },
  ],
  totalReceived: 5350,
  totalChange: 500,
  deliveryInfo: {
    name: 'Bilal Ahmed',
    phone: '0300-1234567',
    address: 'Street 4, Model Town',
  },
};

function makeFakeRendered(phone = '923001234567'): RenderedInvoiceImage {
  const blob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
  const file = new File([blob], 'hungrybirds-invoice-HBR-88.png', { type: 'image/png' });
  return {
    dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    blob,
    file,
    filename: 'hungrybirds-invoice-HBR-88.png',
    width: 800,
    height: 1200,
    phone,
  };
}

describe('PNG invoice image helpers', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('auto-triggers only for DELIVERY and TAKEAWAY orders with a valid customer phone number', () => {
    expect(shouldAutoSendInvoiceImage(deliverySale, { autoSendImageInvoice: true })).toBe(true);
    expect(shouldAutoSendInvoiceImage(deliverySale, { autoSendImageInvoice: undefined })).toBe(true);
    expect(shouldAutoSendInvoiceImage(deliverySale, { autoSendImageInvoice: false })).toBe(false);

    expect(
      shouldAutoSendInvoiceImage(
        { orderType: 'TAKEAWAY', customer: { name: 'Ali', phone: '+92 321 9876543' } },
        { autoSendImageInvoice: true },
      ),
    ).toBe(true);

    expect(
      shouldAutoSendInvoiceImage(
        { orderType: 'TAKEAWAY', customer: { name: 'Walk-in' } },
        { autoSendImageInvoice: true },
      ),
    ).toBe(false);

    expect(
      shouldAutoSendInvoiceImage(
        { orderType: 'TAKEAWAY', customer: { phone: '123' } },
        { autoSendImageInvoice: true },
      ),
    ).toBe(false);

    expect(
      shouldAutoSendInvoiceImage(
        { orderType: 'DINE_IN', customer: { name: 'Ayesha', phone: '03001234567' } },
        { autoSendImageInvoice: true },
      ),
    ).toBe(false);
  });

  it('builds a clean customer invoice model without leaking internal Instant Price notes', () => {
    const model = buildInvoiceImageModel(deliverySale, {
      ...DEFAULT_PRINTER_SETTINGS,
      qrUrl: 'https://maps.app.goo.gl/abc123?g_st=wa',
    });

    expect(model.orderNumber).toBe('HBR-88');
    expect(model.orderBadge).toBe('DELIVERY ORDER');
    expect(model.customerSectionTitle).toBe('DELIVERY DETAILS');
    expect(model.sharePhone).toBe('923001234567');
    expect(model.filename).toBe('hungrybirds-invoice-HBR-88.png');

    // Deduplicated modifier label, weight line, and Deal components preserved
    expect(model.items[0].baseName).toBe('Zinger Burger');
    expect(model.items[0].modifiersLine).toBe('+ Extra Cheese');
    expect(model.items[0].noteLine).toBe('Note: Less spicy');
    expect(model.items[1].weightLine).toContain('1.5');
    expect(model.items[1].weightLine).toContain('/kg');
    expect(model.items[2].dealLines).toEqual(['- 1x Chicken Leg Pc', '- 2x Rogni Nan']);

    // Flat Rs discount shows "Discount" without "(0%)"
    expect(model.adjustmentRows.find((r) => r.label === 'Discount')?.value).toBe('-Rs 200.00');
    expect(model.adjustmentRows.find((r) => r.label.includes('Loyalty'))?.value).toBe('-Rs 50.00');
    expect(model.totalAmountValue).toBe('Rs 4,850.00');
    expect(model.itemCountLabel).toBe('Total Items: 3');
    expect(model.totalQtyLabel).toBe('Total Qty: 4');

    // Split payments + QR tracking params stripped
    expect(model.paymentRows.some((r) => r.label === 'Paid (Cash)')).toBe(true);
    expect(model.paymentRows.some((r) => r.label === 'Paid (Online)')).toBe(true);
    expect(model.paymentRows.some((r) => r.label === 'Change Returned' && r.value === 'Rs 500.00')).toBe(true);
    expect(model.paidStamp).toBe('PAID');
    expect(model.qrUrl).toBe('https://maps.app.goo.gl/abc123');
    expect(model.contactLine).toContain('For Delivery Contact:');

    // Internal owner pricing notes MUST never appear in customer image invoice
    const serialized = JSON.stringify(model);
    expect(serialized).not.toContain('SECRET_OWNER_NOTE');
    expect(serialized).not.toContain('priceOverride');
    expect(serialized).not.toContain('originalPrice');
  });

  it('respects PrinterSettings visibility toggles and sanitizes filenames', () => {
    const minimal = buildInvoiceImageModel(deliverySale, {
      ...DEFAULT_PRINTER_SETTINGS,
      showLogo: false,
      printOrderDetails: false,
      printDeliveryDetails: false,
      printItemPrices: false,
      printTotals: false,
      printPayments: false,
      printFooter: false,
    });
    expect(minimal.showLogo).toBe(false);
    expect(minimal.showOrderDetails).toBe(false);
    expect(minimal.customerLines).toEqual([]);
    expect(minimal.showItemPrices).toBe(false);
    expect(minimal.showTotals).toBe(false);
    expect(minimal.showPayments).toBe(false);
    expect(minimal.showFooter).toBe(false);
    expect(minimal.qrUrl).toBe('');

    expect(buildInvoiceFilename({ id: 9, orderNumber: 'HBR/9 #A' })).toBe('hungrybirds-invoice-HBR-9-A.png');
  });

  it('builds chat-only WhatsApp URLs with zero prefilled message text', () => {
    expect(buildWhatsAppChatOnlyUrl('0300-1234567')).toBe('https://api.whatsapp.com/send?phone=923001234567');
    expect(buildWhatsAppChatOnlyUrl('+92 0321 1112233')).toBe('https://api.whatsapp.com/send?phone=923211112233');
    expect(buildWhatsAppChatOnlyUrl('')).toBe('https://api.whatsapp.com/send');
    expect(buildWhatsAppChatOnlyUrl('03001234567')).not.toContain('text=');
  });

  it('shares pure PNG file via native Share API on mobile without any receipt text', async () => {
    const shareSpy = vi.fn(async () => undefined);
    const canShareSpy = vi.fn(() => true);
    const openSpy = vi.fn();
    vi.stubGlobal('navigator', { share: shareSpy, canShare: canShareSpy });
    vi.stubGlobal('window', { open: openSpy });

    const rendered = makeFakeRendered();
    const res = await shareInvoiceImage(deliverySale, rendered);

    expect(res).toEqual({ mode: 'native_file', phone: '923001234567', copied: false });
    expect(shareSpy).toHaveBeenCalledTimes(1);
    expect(shareSpy).toHaveBeenCalledWith({ files: [rendered.file] });
    expect(openSpy).not.toHaveBeenCalled();

    // User cancels native share sheet -> returns cancelled without opening fallback
    shareSpy.mockRejectedValueOnce(Object.assign(new Error('Cancelled'), { name: 'AbortError' }));
    const cancelRes = await shareInvoiceImage(deliverySale, rendered);
    expect(cancelRes.mode).toBe('cancelled');
    expect(openSpy).not.toHaveBeenCalled();
  });

  it('copies PNG image to clipboard and opens empty direct WhatsApp chat on desktop', async () => {
    const writeSpy = vi.fn(async () => undefined);
    const openSpy = vi.fn();
    class FakeClipboardItem {
      data: Record<string, Blob>;
      constructor(data: Record<string, Blob>) {
        this.data = data;
      }
    }
    vi.stubGlobal('ClipboardItem', FakeClipboardItem);
    vi.stubGlobal('navigator', { clipboard: { write: writeSpy }, canShare: () => false });
    vi.stubGlobal('window', { open: openSpy });

    const rendered = makeFakeRendered('923001234567');
    const res = await shareInvoiceImage(deliverySale, rendered);

    expect(res).toEqual({ mode: 'clipboard_whatsapp', phone: '923001234567', copied: true });
    expect(writeSpy).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledWith('https://api.whatsapp.com/send?phone=923001234567', '_blank', 'noopener');
  });

  it('falls back to PNG download + chat-only WhatsApp when clipboard write is blocked', async () => {
    const clickSpy = vi.fn();
    const removeSpy = vi.fn();
    const linkMock = { href: '', download: '', click: clickSpy, remove: removeSpy };
    const openSpy = vi.fn();
    vi.stubGlobal('navigator', {
      clipboard: { write: vi.fn(async () => { throw new Error('Blocked'); }) },
      canShare: () => false,
    });
    vi.stubGlobal('ClipboardItem', class { constructor(public data: Record<string, Blob>) {} });
    vi.stubGlobal('document', {
      createElement: vi.fn(() => linkMock),
      body: { appendChild: vi.fn() },
    });
    vi.stubGlobal('window', { open: openSpy });

    const rendered = makeFakeRendered('923001234567');
    const res = await shareInvoiceImage(deliverySale, rendered);

    expect(res).toEqual({ mode: 'download_whatsapp', phone: '923001234567', copied: false });
    expect(linkMock.download).toBe('hungrybirds-invoice-HBR-88.png');
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledWith('https://api.whatsapp.com/send?phone=923001234567', '_blank', 'noopener');
  });

  it('bypasses native mobile share sheet when preferDirectChat is true to open that customer chat directly', async () => {
    const shareSpy = vi.fn(async () => undefined);
    const writeSpy = vi.fn(async () => undefined);
    const openSpy = vi.fn();
    class FakeClipboardItem {
      data: Record<string, Blob>;
      constructor(data: Record<string, Blob>) {
        this.data = data;
      }
    }
    vi.stubGlobal('ClipboardItem', FakeClipboardItem);
    vi.stubGlobal('navigator', {
      share: shareSpy,
      canShare: () => true,
      clipboard: { write: writeSpy },
    });
    vi.stubGlobal('window', { open: openSpy });

    const rendered = makeFakeRendered('923001234567');
    const res = await shareInvoiceImage(deliverySale, rendered, { preferDirectChat: true });

    expect(res).toEqual({ mode: 'clipboard_whatsapp', phone: '923001234567', copied: true });
    expect(shareSpy).not.toHaveBeenCalled();
    expect(openSpy).toHaveBeenCalledWith('https://api.whatsapp.com/send?phone=923001234567', '_blank', 'noopener');
  });

  it('opens, safely populates, navigates, and closes a pending WhatsApp chat tab', () => {
    const replaceSpy = vi.fn();
    const closeSpy = vi.fn();
    const createdNodes: Array<{ tag: string; textContent: string; children: unknown[]; style: Record<string, string> }> = [];
    const fakeBody = {
      style: {} as Record<string, string>,
      innerHTML: 'old',
      children: [] as unknown[],
      appendChild(node: unknown) {
        this.children.push(node);
      },
    };
    const fakeDoc = {
      title: '',
      body: fakeBody,
      createElement(tag: string) {
        const node = {
          tag,
          textContent: '',
          children: [] as unknown[],
          style: {} as Record<string, string>,
          appendChild(child: unknown) {
            this.children.push(child);
          },
        };
        createdNodes.push(node);
        return node;
      },
    };
    const fakePopup = {
      closed: false,
      opener: {} as unknown,
      document: fakeDoc,
      location: { replace: replaceSpy, href: 'about:blank' },
      close: closeSpy,
    };
    vi.stubGlobal('window', { open: vi.fn(() => fakePopup) });

    const popup = openPendingWhatsAppTab('923001234567');
    expect(popup).toBe(fakePopup);
    expect(fakeDoc.title).toContain('WhatsApp');
    expect(createdNodes.some((n) => n.textContent.includes('+923001234567'))).toBe(true);

    expect(navigatePendingWhatsAppTab(popup, '0300-1234567')).toBe(true);
    expect(replaceSpy).toHaveBeenCalledWith('https://api.whatsapp.com/send?phone=923001234567');
    expect(fakePopup.opener).toBeNull();

    closePendingWhatsAppTab(popup);
    expect(closeSpy).toHaveBeenCalledTimes(1);

    expect(navigatePendingWhatsAppTab(null, '03001234567')).toBe(false);
    fakePopup.closed = true;
    expect(navigatePendingWhatsAppTab(fakePopup as unknown as Window, '03001234567')).toBe(false);
  });

  it('supports deferred ClipboardItem promise writes and clean cancellation', async () => {
    const writeSpy = vi.fn(async (items: Array<{ data: Record<string, Promise<Blob>> }>) => {
      const resolved = await items[0].data['image/png'];
      expect(resolved.type).toBe('image/png');
    });
    class FakeClipboardItem {
      data: Record<string, Promise<Blob>>;
      constructor(data: Record<string, Promise<Blob>>) {
        this.data = data;
      }
    }
    vi.stubGlobal('ClipboardItem', FakeClipboardItem);
    vi.stubGlobal('navigator', { clipboard: { write: writeSpy } });

    const pending = createPendingClipboardImageCopy();
    pending.resolve(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }));
    expect(await pending.writePromise).toBe(true);
    expect(writeSpy).toHaveBeenCalledTimes(1);

    const rejectedCopy = createPendingClipboardImageCopy();
    rejectedCopy.cancel();
    expect(await rejectedCopy.writePromise).toBe(false);
  });
});
