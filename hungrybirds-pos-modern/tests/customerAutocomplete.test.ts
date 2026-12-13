import { describe, expect, it } from 'vitest';
import {
  applyCustomerSuggestion,
  isCustomerAlreadySelected,
  searchCustomerSuggestions,
} from '../src/lib/customers';
import type { Customer } from '../src/lib/db/types';

const SAMPLE_CUSTOMERS: Customer[] = [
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
  {
    id: '03244779507',
    phone: '03244779507',
    name: 'hassan',
    address: 'warra sattar',
    totalOrders: 2,
    totalSpent: 4390,
    loyaltyPoints: 43,
    createdAt: '2026-11-20T10:00:00.000Z',
    updatedAt: '2026-12-13T11:00:00.000Z',
  },
  {
    id: '03214861024',
    phone: '03214861024',
    name: 'awan sab',
    address: 'kotli ghasoi',
    totalOrders: 2,
    totalSpent: 2390,
    loyaltyPoints: 23,
    createdAt: '2026-11-22T10:00:00.000Z',
    updatedAt: '2026-12-13T09:00:00.000Z',
  },
  {
    id: '03001112222',
    phone: '03001112222',
    name: 'Ali Hassan',
    totalOrders: 5,
    totalSpent: 6000,
    loyaltyPoints: 60,
    createdAt: '2026-10-01T10:00:00.000Z',
    updatedAt: '2026-12-12T09:00:00.000Z',
  },
];

describe('Customer Name & Phone Autocomplete (Slice 58)', () => {
  it('ranks name prefix matches ahead of word-start, substring, and address matches', () => {
    expect(searchCustomerSuggestions(SAMPLE_CUSTOMERS, '')).toEqual([]);

    // Exact/prefix "hassan" ranks ahead of word-start "Ali Hassan"
    const hassanHits = searchCustomerSuggestions(SAMPLE_CUSTOMERS, 'hassan', 'name');
    expect(hassanHits.map((c) => c.phone)).toEqual(['03244779507', '03001112222']);

    // Partial word "sab" matches all three customers sorted by highest totalOrders then recency
    const sabHits = searchCustomerSuggestions(SAMPLE_CUSTOMERS, 'sab', 'name');
    expect(sabHits.map((c) => c.name)).toEqual(['mubashir sab', 'awan sab', 'siddiq sab']);

    // Address match (3+ chars) finds customers in that neighborhood
    const areaHits = searchCustomerSuggestions(SAMPLE_CUSTOMERS, 'kotli', 'name');
    expect(areaHits.map((c) => c.phone)).toEqual(['03214861024']);
  });

  it('requires 3+ digits in phone mode and matches +92 and 03xx variants canonically', () => {
    expect(searchCustomerSuggestions(SAMPLE_CUSTOMERS, '03', 'phone')).toEqual([]);
    expect(searchCustomerSuggestions(SAMPLE_CUSTOMERS, '0300435', 'phone').map((c) => c.name)).toEqual([
      'siddiq sab',
    ]);
    expect(searchCustomerSuggestions(SAMPLE_CUSTOMERS, '+92 300 9481358', 'phone').map((c) => c.name)).toEqual([
      'mubashir sab',
    ]);
  });

  it('populates phone, name, and address on selection while clearing stale prior addresses', () => {
    const pickedWithAddress = applyCustomerSuggestion(
      { name: 'sid' },
      SAMPLE_CUSTOMERS[0],
      'DELIVERY',
    );
    expect(pickedWithAddress).toEqual({
      phone: '03004359495',
      name: 'siddiq sab',
      address: 'warra sattar',
    });

    const pickedWithoutAddress = applyCustomerSuggestion(
      { name: 'ali', phone: '03004359495', address: 'warra sattar' },
      SAMPLE_CUSTOMERS[4],
      'DELIVERY',
    );
    expect(pickedWithoutAddress).toEqual({
      phone: '03001112222',
      name: 'Ali Hassan',
    });
  });

  it('detects when the exact suggested customer is already selected across phone formats', () => {
    expect(
      isCustomerAlreadySelected({ name: 'siddiq sab', phone: '+92 300 4359495' }, SAMPLE_CUSTOMERS[0]),
    ).toBe(true);
    expect(isCustomerAlreadySelected({ name: 'siddiq', phone: '03004359495' }, SAMPLE_CUSTOMERS[0])).toBe(
      false,
    );
  });
});
