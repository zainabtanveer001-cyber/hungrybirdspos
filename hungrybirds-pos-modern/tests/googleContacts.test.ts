import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Customer } from '../src/lib/db/types';

const { store, deleteCustomerSpy } = vi.hoisted(() => ({
  store: {
    customers: new Map<string, Customer>(),
    settings: new Map<string, { key: string; value: unknown }>(),
  },
  deleteCustomerSpy: vi.fn(),
}));

vi.mock('../src/lib/db', () => ({
  db: {
    customers: {
      get: async (id: string) => store.customers.get(id),
      put: async (row: Customer) => {
        store.customers.set(row.id, { ...row });
        return row.id;
      },
      delete: deleteCustomerSpy,
      toArray: async () => [...store.customers.values()],
    },
    settings: {
      get: async (key: string) => store.settings.get(key),
      put: async (row: { key: string; value: unknown }) => {
        store.settings.set(row.key, { ...row });
        return row.key;
      },
      delete: async (key: string) => {
        store.settings.delete(key);
      },
    },
    transaction: async (...args: unknown[]) => {
      const fn = args[args.length - 1] as () => unknown;
      return await fn();
    },
  },
}));

import { mergeCustomerRecords } from '../src/lib/syncMap';
import {
  getActiveGoogleToken,
  getGoogleSessionSnapshot,
  getGoogleSyncState,
  GOOGLE_SCOPE_MISSING_MESSAGE,
  GoogleAuthExpiredError,
  hasGrantedContactsScope,
  isInsufficientScopeError,
  parseGooglePerson,
  runGoogleContactsSync,
  saveGoogleContactsConfig,
  setInMemoryGoogleSession,
  syncSingleCustomerToGoogle,
} from '../src/lib/googleContacts';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Google Contacts 2-Way Sync, Checkout Push & Security Headers (Slice 57)', () => {
  beforeEach(() => {
    store.customers.clear();
    store.settings.clear();
    deleteCustomerSpy.mockClear();
    setInMemoryGoogleSession(null);
  });

  afterEach(() => {
    setInMemoryGoogleSession(null);
    vi.restoreAllMocks();
  });

  it('filters deleted contacts and enforces label membership in parseGooglePerson', () => {
    expect(
      parseGooglePerson({
        resourceName: 'people/c1',
        metadata: { deleted: true },
        phoneNumbers: [{ value: '+923001112233' }],
      }),
    ).toBeNull();

    const unlabeled = {
      resourceName: 'people/c2',
      etag: 'etag-2',
      names: [{ displayName: 'Saad' }],
      phoneNumbers: [{ value: '0300 4445556', canonicalForm: '+923004445556' }],
      memberships: [{ contactGroupMembership: { contactGroupResourceName: 'contactGroups/myContacts' } }],
    };

    expect(parseGooglePerson(unlabeled)).toMatchObject({
      name: 'Saad',
      phones: ['0300 4445556', '+923004445556'],
      googleResourceName: 'people/c2',
      googleEtag: 'etag-2',
    });
    expect(parseGooglePerson(unlabeled, 'contactGroups/hb')).toBeNull();
  });

  it('performs full 2-way sync, creates label group, ignores deleted tombstones, and reuses incremental syncToken + recovers on 410', async () => {
    await saveGoogleContactsConfig({
      clientId: 'demo.apps.googleusercontent.com',
      connectedEmail: 'shop@gmail.com',
      syncScope: 'all',
      labelName: 'Hungry Birds Customers',
    });

    // Local customer created at checkout (not yet pushed to Google)
    store.customers.set('03009998877', {
      id: '03009998877',
      phone: '03009998877',
      name: 'Walkin Omar',
      totalOrders: 2,
      totalSpent: 1500,
      loyaltyPoints: 15,
      source: 'POS',
      createdAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-01T10:00:00.000Z',
    });

    // Local customer saved permanently even if Google marks deleted
    store.customers.set('03112223344', {
      id: '03112223344',
      phone: '03112223344',
      name: 'Permanent Local Customer',
      totalOrders: 1,
      totalSpent: 600,
      loyaltyPoints: 6,
      googleResourceName: 'people/cDeleted',
      createdAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-01T10:00:00.000Z',
    });

    setInMemoryGoogleSession({
      accessToken: 'tok_live',
      expiresAt: Date.now() + 3600_000,
      email: 'shop@gmail.com',
    });

    const createdPayloads: any[] = [];
    const seenUrls: string[] = [];

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      seenUrls.push(url);

      if (url.includes('/contactGroups') && (!init?.method || init.method === 'GET')) {
        return jsonResponse(200, { contactGroups: [] });
      }
      if (url.endsWith('/contactGroups') && init?.method === 'POST') {
        return jsonResponse(200, { resourceName: 'contactGroups/hb_label', name: 'Hungry Birds Customers' });
      }
      if (url.includes('/people/me/connections')) {
        if (url.includes('syncToken=sync_tok_v1')) {
          return jsonResponse(410, { error: { code: 410, message: 'EXPIRED_SYNC_TOKEN' } });
        }
        return jsonResponse(200, {
          connections: [
            {
              resourceName: 'people/cPhone1',
              etag: 'e1',
              names: [{ displayName: 'Nadia Phone' }],
              phoneNumbers: [{ value: '+92 322 5556667' }],
              addresses: [{ formattedValue: 'Johar Town Lahore' }],
              metadata: { sources: [{ type: 'CONTACT', updateTime: '2026-12-13T10:00:00.000Z' }] },
            },
            {
              resourceName: 'people/cDeleted',
              metadata: { deleted: true },
            },
          ],
          nextSyncToken: seenUrls.some((u) => u.includes('syncToken=sync_tok_v1')) ? 'sync_tok_v2' : 'sync_tok_v1',
        });
      }
      if (url.includes('/people:createContact') && init?.method === 'POST') {
        createdPayloads.push(JSON.parse(String(init.body)));
        return jsonResponse(200, { resourceName: 'people/cOmarCreated', etag: 'etag-omar' });
      }
      return jsonResponse(404, {});
    }) as unknown as typeof fetch;

    const first = await runGoogleContactsSync({ fetchFn: mockFetch });
    expect(first).toMatchObject({
      pulledAdded: 1,
      pulledUpdated: 0,
      pushedCreated: 1,
      fullResync: true,
    });
    expect(deleteCustomerSpy).not.toHaveBeenCalled();
    expect(store.customers.has('03112223344')).toBe(true);

    const nadia = store.customers.get('03225556667')!;
    expect(nadia).toMatchObject({
      name: 'Nadia Phone',
      address: 'Johar Town Lahore',
      source: 'GOOGLE',
      googleResourceName: 'people/cPhone1',
    });

    const omar = store.customers.get('03009998877')!;
    expect(omar.googleResourceName).toBe('people/cOmarCreated');
    expect(omar.googleEtag).toBe('etag-omar');
    expect(createdPayloads).toHaveLength(1);
    expect(createdPayloads[0]).toMatchObject({
      names: [{ givenName: 'Walkin Omar' }],
      phoneNumbers: [{ value: '+923009998877', type: 'mobile' }],
      memberships: [{ contactGroupMembership: { contactGroupResourceName: 'contactGroups/hb_label' } }],
    });

    const stateAfterFirst = await getGoogleSyncState();
    expect(stateAfterFirst.syncToken).toBe('sync_tok_v1');

    // Second run uses saved syncToken, hits 410 EXPIRED_SYNC_TOKEN, and transparently recovers cleanly
    const second = await runGoogleContactsSync({ fetchFn: mockFetch });
    expect(second.fullResync).toBe(true);
    expect((await getGoogleSyncState()).syncToken).toBe('sync_tok_v2');
    expect(seenUrls.some((u) => u.includes('syncToken=sync_tok_v1'))).toBe(true);
  });

  it('transitions in-memory session to expired on HTTP 401 without clearing local CRM', async () => {
    setInMemoryGoogleSession({
      accessToken: 'tok_bad',
      expiresAt: Date.now() + 3600_000,
      email: 'shop@gmail.com',
    });

    const mock401Fetch = vi.fn(async () => jsonResponse(401, { error: { message: 'Invalid Credentials' } })) as unknown as typeof fetch;

    await expect(runGoogleContactsSync({ fetchFn: mock401Fetch })).rejects.toThrow(GoogleAuthExpiredError);
    expect(getActiveGoogleToken()).toBeNull();
    expect(getGoogleSessionSnapshot().status).toBe('expired');
  });

  it('detects missing contacts scope in token responses and HTTP 403 responses cleanly', async () => {
    expect(
      hasGrantedContactsScope(
        'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/contacts',
      ),
    ).toBe(true);
    expect(hasGrantedContactsScope('openid https://www.googleapis.com/auth/userinfo.email')).toBe(false);
    expect(hasGrantedContactsScope('https://www.googleapis.com/auth/contacts.readonly')).toBe(false);

    expect(
      isInsufficientScopeError(403, {
        error: { status: 'PERMISSION_DENIED', message: 'Request had insufficient authentication scopes.' },
      }),
    ).toBe(true);
    expect(
      isInsufficientScopeError(403, {
        error: { status: 'PERMISSION_DENIED', details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }] },
      }),
    ).toBe(true);
    expect(isInsufficientScopeError(403, { error: { message: 'Forbidden' } })).toBe(false);

    setInMemoryGoogleSession({
      accessToken: 'tok_email_only',
      expiresAt: Date.now() + 3600_000,
      email: 'hungrybirds319@gmail.com',
    });

    const mock403ScopeFetch = vi.fn(async () =>
      jsonResponse(403, {
        error: {
          code: 403,
          message: 'Request had insufficient authentication scopes.',
          status: 'PERMISSION_DENIED',
        },
      }),
    ) as unknown as typeof fetch;

    await expect(runGoogleContactsSync({ fetchFn: mock403ScopeFetch })).rejects.toThrow(
      GOOGLE_SCOPE_MISSING_MESSAGE,
    );
    expect(getActiveGoogleToken()).toBeNull();
    expect(getGoogleSessionSnapshot()).toMatchObject({
      status: 'error',
      error: GOOGLE_SCOPE_MISSING_MESSAGE,
    });
  });

  it('pushes new checkout customers and non-destructively updates existing Google Contacts on name edit', async () => {
    setInMemoryGoogleSession({
      accessToken: 'tok_live',
      expiresAt: Date.now() + 3600_000,
      email: 'shop@gmail.com',
    });

    store.customers.set('03018889900', {
      id: '03018889900',
      phone: '03018889900',
      name: 'Imran Checkout',
      totalOrders: 1,
      totalSpent: 900,
      loyaltyPoints: 9,
      createdAt: '2026-12-13T12:00:00.000Z',
      updatedAt: '2026-12-13T12:00:00.000Z',
    });

    let patchCalls = 0;
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/contactGroups')) {
        return jsonResponse(200, {
          contactGroups: [
            { resourceName: 'contactGroups/hb', name: 'Hungry Birds Customers', groupType: 'USER_CONTACT_GROUP' },
          ],
        });
      }
      if (url.includes('/people:createContact') && init?.method === 'POST') {
        return jsonResponse(200, { resourceName: 'people/cImran', etag: 'etag-1' });
      }
      if (url.includes('/people/cImran') && (!init?.method || init.method === 'GET')) {
        return jsonResponse(200, {
          resourceName: 'people/cImran',
          etag: 'etag-1',
          names: [{ displayName: 'Imran Checkout' }],
          phoneNumbers: [{ value: '+923018889900' }, { value: '+923331112223' }],
        });
      }
      if (url.includes('/people/cImran:updateContact') && init?.method === 'PATCH') {
        patchCalls++;
        const payload = JSON.parse(String(init.body));
        expect(payload.names).toEqual([{ givenName: 'Imran Edited Name' }]);
        expect(url).toContain('updatePersonFields=names');
        return jsonResponse(200, { resourceName: 'people/cImran', etag: 'etag-2' });
      }
      return jsonResponse(404, {});
    }) as unknown as typeof fetch;

    expect(await syncSingleCustomerToGoogle('+92 301 8889900', mockFetch)).toBe('created');
    expect(store.customers.get('03018889900')?.googleResourceName).toBe('people/cImran');

    // No-op when nothing changed
    expect(await syncSingleCustomerToGoogle('03018889900', mockFetch)).toBe('skipped');
    expect(patchCalls).toBe(0);

    // Name updated in CRM pushes non-destructive PATCH (updatePersonFields=names)
    const current = store.customers.get('03018889900')!;
    store.customers.set('03018889900', { ...current, name: 'Imran Edited Name' });
    expect(await syncSingleCustomerToGoogle('03018889900', mockFetch)).toBe('updated');
    expect(patchCalls).toBe(1);
    expect(store.customers.get('03018889900')?.googleEtag).toBe('etag-2');
  });

  it('preserves googleResourceName, googleEtag, and source when merging Firestore customer snapshots', () => {
    const merged = mergeCustomerRecords(
      {
        id: '03001234567',
        phone: '03001234567',
        name: 'Tariq',
        totalOrders: 2,
        totalSpent: 1200,
        loyaltyPoints: 12,
        googleResourceName: 'people/c777',
        googleEtag: 'etag-local',
        source: 'POS',
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
      {
        id: '03001234567',
        phone: '03001234567',
        name: 'Tariq Cloud',
        totalOrders: 3,
        totalSpent: 1900,
        loyaltyPoints: 19,
        updatedAt: '2026-12-05T00:00:00.000Z',
      },
    );

    expect(merged.googleResourceName).toBe('people/c777');
    expect(merged.googleEtag).toBe('etag-local');
    expect(merged.source).toBe('POS');
    expect(merged.totalOrders).toBe(3);
  });

  it('allows Google GIS & People API in vercel.json and netlify.toml CSP without relaxing frame-ancestors or unsafe-eval', () => {
    const repoRoot = path.resolve(process.cwd(), '..');
    const vercel = fs.readFileSync(path.join(repoRoot, 'vercel.json'), 'utf8');
    const netlify = fs.readFileSync(path.join(repoRoot, 'netlify.toml'), 'utf8');

    for (const content of [vercel, netlify]) {
      expect(content).toContain('https://accounts.google.com');
      expect(content).toContain("frame-src 'self' https://accounts.google.com");
      expect(content).toContain("frame-ancestors 'none'");
      expect(content).not.toContain('unsafe-eval');
    }
  });
});
