import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Customer } from '../src/lib/db/types';

const fixtures = vi.hoisted(() => ({
  customers: [] as Customer[],
}));

vi.mock('../src/lib/useLive', () => ({
  useLive: (querier: () => unknown) => {
    const src = querier.toString();
    if (src.includes('.customers')) return fixtures.customers;
    return [];
  },
}));

import { CustomerPanel } from '../src/components/CustomerPanel';

const NOOP = () => {};

describe('CustomerPanel Instant Name & Phone Autocomplete UI (Slice 58)', () => {
  beforeEach(() => {
    fixtures.customers = [
      {
        id: '03004359495',
        phone: '03004359495',
        name: 'siddiq sab',
        address: 'warra sattar',
        totalOrders: 1,
        totalSpent: 4000,
        loyaltyPoints: 40,
        source: 'GOOGLE',
        googleResourceName: 'people/c1',
        createdAt: '2026-12-01T10:00:00.000Z',
        updatedAt: '2026-12-13T10:00:00.000Z',
      },
      {
        id: '03009481358',
        phone: '03009481358',
        name: 'mubashir sab',
        address: 'warra sattar',
        totalOrders: 4,
        totalSpent: 7550,
        loyaltyPoints: 74,
        source: 'POS',
        createdAt: '2026-11-15T10:00:00.000Z',
        updatedAt: '2026-12-13T12:00:00.000Z',
      },
    ];
  });

  it('shows matching phone, address, Google badge, and order count when typing a customer name in Delivery', () => {
    const html = renderToStaticMarkup(
      <CustomerPanel
        orderType="DELIVERY"
        customer={{ name: 'siddiq' }}
        loyaltyBalance={0}
        loyaltyPoints={0}
        defaultActiveField="name"
        onChange={NOOP}
        onRedeem={NOOP}
      />,
    );

    expect(html).toContain('role="listbox"');
    expect(html).toContain('siddiq sab');
    expect(html).toContain('03004359495');
    expect(html).toContain('warra sattar');
    expect(html).toContain('>Google<');
    expect(html).toContain('1 orders');
  });

  it('hides the redundant dropdown once the matching customer name and phone are already selected', () => {
    const html = renderToStaticMarkup(
      <CustomerPanel
        orderType="DELIVERY"
        customer={{ name: 'siddiq sab', phone: '03004359495', address: 'warra sattar' }}
        loyaltyBalance={40}
        loyaltyPoints={0}
        defaultActiveField="name"
        onChange={NOOP}
        onRedeem={NOOP}
      />,
    );

    expect(html).not.toContain('role="listbox"');
  });

  it('shows matching saved customers when typing digits in Phone Number', () => {
    const html = renderToStaticMarkup(
      <CustomerPanel
        orderType="DINE_IN"
        customer={{ phone: '0300948' }}
        loyaltyBalance={0}
        loyaltyPoints={0}
        defaultActiveField="phone"
        onChange={NOOP}
        onRedeem={NOOP}
      />,
    );

    expect(html).toContain('role="listbox"');
    expect(html).toContain('mubashir sab');
    expect(html).toContain('03009481358');
    expect(html).toContain('4 orders');
  });
});
