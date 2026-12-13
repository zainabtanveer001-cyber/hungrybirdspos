import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Customer } from '../src/lib/db/types';

const { store, customerDeleteSpy } = vi.hoisted(() => ({
  store: {
    customers: new Map<string, Customer>(),
  },
  customerDeleteSpy: vi.fn(),
}));

vi.mock('../src/lib/db', () => ({
  db: {
    customers: {
      get: async (id: string) => store.customers.get(id),
      put: async (row: Customer) => {
        store.customers.set(row.id, { ...row });
        return row.id;
      },
      delete: customerDeleteSpy,
      toArray: async () => [...store.customers.values()],
    },
    transaction: async (...args: unknown[]) => {
      const fn = args[args.length - 1] as () => unknown;
      return await fn();
    },
  },
}));

import { getCustomer, upsertCustomer } from '../src/lib/customers';
import {
  exportCustomersToVcf,
  formatPosCustomerPhone,
  importPhoneContactsToDb,
  mergeExternalContactIntoCustomer,
  parseGoogleContactsCsv,
  parseImportedContactsFile,
  parseVcfContacts,
  toGooglePhoneFormat,
} from '../src/lib/phoneContacts';

describe('Phone Contacts Normalization, Merge & vCard/CSV Import-Export (Slice 57)', () => {
  beforeEach(() => {
    store.customers.clear();
    customerDeleteSpy.mockClear();
  });

  it('normalizes Pakistani and international phone formats cleanly both ways', () => {
    expect(formatPosCustomerPhone('+92 300 1234567')).toBe('03001234567');
    expect(formatPosCustomerPhone('0092 300-1234567')).toBe('03001234567');
    expect(formatPosCustomerPhone('923001234567')).toBe('03001234567');
    expect(formatPosCustomerPhone('9203001234567')).toBe('03001234567');
    expect(formatPosCustomerPhone('0300 1234567')).toBe('03001234567');
    expect(formatPosCustomerPhone('+1 555 234 5678')).toBe('15552345678');
    expect(formatPosCustomerPhone('123')).toBe('');

    expect(toGooglePhoneFormat('03001234567')).toBe('+923001234567');
    expect(toGooglePhoneFormat('051-1234567')).toBe('+92511234567');
    expect(toGooglePhoneFormat('+9203001234567')).toBe('+923001234567');
    expect(toGooglePhoneFormat('00447911123456')).toBe('+447911123456');
    expect(toGooglePhoneFormat('+15552345678')).toBe('+15552345678');
  });

  it('merges phone contacts without duplicating canonical numbers or clobbering CRM history', async () => {
    store.customers.set('03092612601', {
      id: '03092612601',
      phone: '03092612601',
      name: 'Ahsan Sab VIP',
      totalOrders: 4,
      totalSpent: 4800,
      loyaltyPoints: 48,
      lastVisit: '2026-12-10T18:00:00.000Z',
      createdAt: '2025-05-01T10:00:00.000Z',
      updatedAt: '2026-12-10T18:00:00.000Z',
    });

    const summary = await importPhoneContactsToDb(
      [
        {
          name: 'Ahsan (Phone Old)',
          phones: ['+92 309 2612601'],
          address: 'Phase 5, Defence',
          googleResourceName: 'people/c101',
          googleEtag: 'etag-1',
          updatedAt: '2025-02-01T10:00:00.000Z', // Older than POS custom edit
        },
        {
          name: 'Zainab',
          phones: ['0321-7654321'],
        },
        {
          name: 'Bad Short',
          phones: ['123'],
        },
      ],
      'GOOGLE',
    );

    expect(summary).toEqual({ added: 1, updated: 1, skipped: 1, total: 3 });
    expect(customerDeleteSpy).not.toHaveBeenCalled();
    expect(store.customers.size).toBe(2);

    const ahsan = store.customers.get('03092612601')!;
    expect(ahsan.name).toBe('Ahsan Sab VIP');
    expect(ahsan.address).toBe('Phase 5, Defence');
    expect(ahsan.totalOrders).toBe(4);
    expect(ahsan.totalSpent).toBe(4800);
    expect(ahsan.loyaltyPoints).toBe(48);
    expect(ahsan.googleResourceName).toBe('people/c101');
    expect(ahsan.source).toBe('POS');

    const zainab = store.customers.get('03217654321')!;
    expect(zainab.name).toBe('Zainab');
    expect(zainab.source).toBe('GOOGLE');
    expect(zainab.totalOrders).toBe(0);

    // Repeating exact same sync is idempotent and performs 0 redundant writes
    const unchanged = mergeExternalContactIntoCustomer(
      ahsan,
      {
        name: 'Ahsan (Phone Old)',
        phones: ['+92 309 2612601'],
        address: 'Phase 5, Defence',
        googleResourceName: 'people/c101',
        googleEtag: 'etag-1',
        updatedAt: '2025-02-01T10:00:00.000Z',
      },
      'GOOGLE',
    );
    expect(unchanged?.status).toBe('unchanged');

    // Newer edit on phone updates existing name cleanly
    const newerEdit = mergeExternalContactIntoCustomer(
      ahsan,
      {
        name: 'Ahsan New Shop Name',
        phones: ['+92 309 2612601'],
        updatedAt: '2099-01-01T00:00:00.000Z',
      },
      'GOOGLE',
    );
    expect(newerEdit?.status).toBe('updated');
    expect(newerEdit?.customer.name).toBe('Ahsan New Shop Name');
  });

  it('round-trips customers through RFC 2426 vCard (.vcf) and handles iPhone grouped & Quoted-Printable contacts', () => {
    const customers: Customer[] = [
      {
        id: '03001234567',
        phone: '03001234567',
        name: 'Bilal, Office; #1',
        address: 'Plot 5, DHA\nLahore',
        totalOrders: 3,
        totalSpent: 2500,
        loyaltyPoints: 25,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];

    const vcf = exportCustomersToVcf(customers, 'Hungry Birds Customers');
    expect(vcf).toContain('BEGIN:VCARD');
    expect(vcf).toContain('TEL;TYPE=CELL:+923001234567');
    expect(vcf).toContain('CATEGORIES:Hungry Birds Customers');

    const parsedExport = parseVcfContacts(vcf);
    expect(parsedExport).toHaveLength(1);
    expect(parsedExport[0].name).toBe('Bilal, Office; #1');
    expect(parsedExport[0].phones).toEqual(['+923001234567']);
    expect(parsedExport[0].address).toContain('Plot 5, DHA');

    const mixedVcf = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      'N:Khan;Hamza;;;',
      'item1.TEL;type=CELL:+92 333 9876543',
      'item1.ADR;type=HOME:;;Street 9;Islamabad;;;',
      'END:VCARD',
      'BEGIN:VCARD',
      'VERSION:2.1',
      'FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:=53=61=72=61=',
      ' =41=6C=69',
      'TEL;CELL:0345-1122334',
      'END:VCARD',
    ].join('\r\n');

    const imported = parseImportedContactsFile('phone_contacts.vcf', mixedVcf);
    expect(imported).toHaveLength(2);
    expect(imported[0]).toMatchObject({
      name: 'Hamza Khan',
      phones: ['+92 333 9876543'],
      address: 'Street 9, Islamabad',
    });
    expect(imported[1]).toMatchObject({
      name: 'Sara Ali',
      phones: ['0345-1122334'],
    });
  });

  it('parses Google Contacts CSV (including ::: multi-phones) and Hungry Birds CRM CSV exports', () => {
    const googleCsv = [
      'Name,Given Name,Family Name,Phone 1 - Value,Address 1 - Formatted',
      '"Usman Tariq",Usman,Tariq,"+92 300 4445556 ::: 03004445556","House 4, Model Town"',
      ',Ayesha,Noor,0312 9988776,',
    ].join('\n');

    const googleRows = parseImportedContactsFile('contacts.csv', googleCsv);
    expect(googleRows).toHaveLength(2);
    expect(googleRows[0]).toEqual({
      name: 'Usman Tariq',
      phones: ['+92 300 4445556', '03004445556'],
      address: 'House 4, Model Town',
    });
    expect(googleRows[1]).toEqual({
      name: 'Ayesha Noor',
      phones: ['0312 9988776'],
    });

    const crmCsv = 'Name,Phone,Total Orders\r\n"Kashif","03011122334",2\r\n';
    expect(parseGoogleContactsCsv(crmCsv)).toEqual([{ name: 'Kashif', phones: ['03011122334'] }]);
  });

  it('resolves and updates existing customers across +92 and 03xx lookups in getCustomer & upsertCustomer', async () => {
    store.customers.set('03001234567', {
      id: '03001234567',
      phone: '03001234567',
      name: 'Farhan',
      address: 'Main Boulevard',
      totalOrders: 1,
      totalSpent: 1000,
      loyaltyPoints: 10,
      source: 'GOOGLE',
      googleResourceName: 'people/c999',
      createdAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-01T10:00:00.000Z',
    });

    const found = await getCustomer('+92 300 1234567');
    expect(found?.id).toBe('03001234567');
    expect(found?.googleResourceName).toBe('people/c999');

    await upsertCustomer({ phone: '923001234567', name: '' }, 550, 0);
    expect(store.customers.size).toBe(1);
    const updated = store.customers.get('03001234567')!;
    expect(updated.totalOrders).toBe(2);
    expect(updated.totalSpent).toBe(1550);
    expect(updated.loyaltyPoints).toBe(15);
    expect(updated.googleResourceName).toBe('people/c999');
    expect(updated.address).toBe('Main Boulevard');
  });
});
