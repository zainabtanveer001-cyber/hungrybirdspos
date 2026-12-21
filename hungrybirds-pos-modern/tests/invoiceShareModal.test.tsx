import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { InvoiceShareModal } from '../src/components/InvoiceShareModal';
import type { Sale } from '../src/lib/db/types';
import type { RenderedInvoiceImage } from '../src/lib/invoiceImage';

const sampleSale: Sale = {
  id: 42,
  localId: 42,
  orderNumber: 'HBR-42',
  timestamp: '2026-12-21T13:20:00.000Z',
  orderType: 'DELIVERY',
  serverUser: 'rehan919',
  items: [{ id: 'm1', menuItemId: 'm1', name: 'Crispy Zinger', price: 650, qty: 2 }],
  subtotal: 1300,
  discountPercent: 0,
  discountAmount: 0,
  deliveryCharge: 100,
  packingCharge: 0,
  taxPercent: 0,
  taxAmount: 0,
  otherCharge: 0,
  total: 1400,
  payments: [{ method: 'Cash', amount: 1400 }],
  totalReceived: 1400,
  totalChange: 0,
  deliveryInfo: { name: 'Ayesha', phone: '03001234567', address: 'Model Town' },
};

const fakeRendered: RenderedInvoiceImage = {
  dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
  blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
  file: new File([new Uint8Array([1, 2, 3])], 'hungrybirds-invoice-HBR-42.png', { type: 'image/png' }),
  filename: 'hungrybirds-invoice-HBR-42.png',
  width: 800,
  height: 1100,
  phone: '923001234567',
};

describe('InvoiceShareModal SSR UI', () => {
  it('renders ready state with PNG preview, copied badge, and image-only WhatsApp CTA', () => {
    const html = renderToStaticMarkup(
      <InvoiceShareModal
        sale={sampleSale}
        username="rehan919"
        autoOpened
        onClose={vi.fn()}
        notify={vi.fn()}
        initialState={{ image: fakeRendered, copied: true, loading: false }}
      />,
    );

    expect(html).toContain('Send Image Invoice');
    expect(html).toContain('Order #HBR-42');
    expect(html).toContain('PNG Image Only');
    expect(html).toContain('Ayesha');
    expect(html).toContain('+923001234567');
    expect(html).toContain('Copied — Ctrl+V in WhatsApp');
    expect(html).toContain('src="data:image/png;base64,iVBORw0KGgo="');
    expect(html).toContain('Open Customer Chat (+923001234567)');
    expect(html).toContain('Download PNG');
    expect(html).toContain('Done');
  });

  it('renders auto-open chat status banners and walk-in WhatsApp fallback CTA', () => {
    const openedHtml = renderToStaticMarkup(
      <InvoiceShareModal
        sale={sampleSale}
        username="rehan919"
        autoOpened
        onClose={vi.fn()}
        notify={vi.fn()}
        initialState={{ image: fakeRendered, copied: true, loading: false, chatStatus: 'opened' }}
      />,
    );
    expect(openedHtml).toContain('WhatsApp chat opened for');
    expect(openedHtml).toContain('+923001234567');

    const blockedHtml = renderToStaticMarkup(
      <InvoiceShareModal
        sale={sampleSale}
        username="rehan919"
        autoOpened
        onClose={vi.fn()}
        notify={vi.fn()}
        initialState={{ image: fakeRendered, copied: true, loading: false, chatStatus: 'blocked' }}
      />,
    );
    expect(blockedHtml).toContain('Browser blocked the automatic tab');

    const walkInHtml = renderToStaticMarkup(
      <InvoiceShareModal
        sale={{ ...sampleSale, orderType: 'DINE_IN', deliveryInfo: undefined, customer: undefined }}
        username="rehan919"
        onClose={vi.fn()}
        notify={vi.fn()}
        initialState={{ image: { ...fakeRendered, phone: '' }, loading: false }}
      />,
    );
    expect(walkInHtml).toContain('Send on WhatsApp (Image)');
    expect(walkInHtml).not.toContain('Open Customer Chat');
  });

  it('renders loading, error, and preview-only states cleanly', () => {
    const loadingHtml = renderToStaticMarkup(
      <InvoiceShareModal
        sale={sampleSale}
        username="rehan919"
        onClose={vi.fn()}
        notify={vi.fn()}
        initialState={{ loading: true }}
      />,
    );
    expect(loadingHtml).toContain('Rendering invoice image');

    const errorHtml = renderToStaticMarkup(
      <InvoiceShareModal
        sale={sampleSale}
        username="rehan919"
        onClose={vi.fn()}
        notify={vi.fn()}
        initialState={{ loading: false, error: 'Canvas unavailable' }}
      />,
    );
    expect(errorHtml).toContain('Canvas unavailable');
    expect(errorHtml).toContain('Retry');

    const previewHtml = renderToStaticMarkup(
      <InvoiceShareModal
        sale={sampleSale}
        username="rehan919"
        previewOnly
        onClose={vi.fn()}
        notify={vi.fn()}
        initialState={{ image: fakeRendered, loading: false }}
      />,
    );
    expect(previewHtml).toContain('Invoice Image Preview');
    expect(previewHtml).not.toContain('Open Customer Chat');
    expect(previewHtml).not.toContain('Send on WhatsApp (Image)');
  });
});
