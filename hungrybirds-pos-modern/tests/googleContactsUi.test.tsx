import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GoogleContactsSyncHandle } from '../src/hooks/useGoogleContactsSync';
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

import { CustomersModal } from '../src/components/CustomersModal';
import { GoogleContactsSyncPanel } from '../src/components/GoogleContactsSyncPanel';
import { defaultGoogleContactsConfig } from '../src/lib/googleContacts';

const NOOP = () => {};

function makeSyncHandle(overrides: Partial<GoogleContactsSyncHandle> = {}): GoogleContactsSyncHandle {
  return {
    enabled: true,
    status: 'disconnected',
    config: defaultGoogleContactsConfig(),
    lastResult: null,
    syncing: false,
    connect: async () => {},
    reconnect: async () => {},
    disconnect: () => {},
    syncNow: async () => null,
    updateConfig: async (patch) => ({ ...defaultGoogleContactsConfig(), ...patch }),
    pushCustomer: async () => {},
    ...overrides,
  };
}

describe('Google Contacts Sync & vCard CRM UI (Slice 57)', () => {
  beforeEach(() => {
    fixtures.customers = [
      {
        id: '03001234567',
        phone: '03001234567',
        name: 'Bilal Ahmed',
        address: 'Block K, Gulberg',
        totalOrders: 3,
        totalSpent: 2400,
        loyaltyPoints: 24,
        source: 'GOOGLE',
        googleResourceName: 'people/c1',
        createdAt: '2026-12-01T10:00:00.000Z',
        updatedAt: '2026-12-10T10:00:00.000Z',
      },
      {
        id: '03219998887',
        phone: '03219998887',
        name: 'Walkin Customer',
        totalOrders: 1,
        totalSpent: 650,
        loyaltyPoints: 6,
        source: 'POS',
        createdAt: '2026-12-05T10:00:00.000Z',
        updatedAt: '2026-12-05T10:00:00.000Z',
      },
    ];
  });

  it('renders Google Contacts Sync, Import .vcf/CSV, Export Phone (.vcf), and Google source badges for Owner and Manager', () => {
    const connectedSync = makeSyncHandle({
      status: 'connected',
      email: 'hungrybirds.shop@gmail.com',
      config: {
        ...defaultGoogleContactsConfig(),
        clientId: '12345.apps.googleusercontent.com',
        connectedEmail: 'hungrybirds.shop@gmail.com',
        lastSyncedAt: '2026-12-13T12:30:00.000Z',
        lastSyncSummary: '+2 from phone',
      },
    });

    const ownerHtml = renderToStaticMarkup(
      <CustomersModal role="OWNER" username="owner" googleSync={connectedSync} onClose={NOOP} notify={NOOP} />,
    );
    expect(ownerHtml).toContain('Google Contacts Sync');
    expect(ownerHtml).toContain('Connected · hungrybirds.shop@gmail.com');
    expect(ownerHtml).toContain('Sync Now');
    expect(ownerHtml).toContain('Import .vcf / CSV');
    expect(ownerHtml).toContain('Export Phone (.vcf)');
    expect(ownerHtml).toContain('Bilal Ahmed');
    expect(ownerHtml).toContain('Block K, Gulberg');
    expect(ownerHtml).toContain('>Google<');

    const mgrHtml = renderToStaticMarkup(
      <CustomersModal role="MANAGER" username="mgr" googleSync={connectedSync} onClose={NOOP} notify={NOOP} />,
    );
    expect(mgrHtml).toContain('Google Contacts Sync');
    expect(mgrHtml).toContain('Import .vcf / CSV');
  });

  it('hides Google Sync and Import controls for Cashier & Waiter while keeping Export Phone (.vcf) & Export CSV', () => {
    const sync = makeSyncHandle({
      status: 'connected',
      email: 'hungrybirds.shop@gmail.com',
    });

    for (const role of ['CASHIER', 'WAITER'] as const) {
      const html = renderToStaticMarkup(
        <CustomersModal role={role} username={role.toLowerCase()} googleSync={sync} onClose={NOOP} notify={NOOP} />,
      );
      expect(html).not.toContain('Google Contacts Sync');
      expect(html).not.toContain('Import .vcf / CSV');
      expect(html).toContain('Export Phone (.vcf)');
      expect(html).toContain('Export CSV');
    }
  });

  it('renders 1-click Reconnect CTA when Google token expires and renders the 4-step free setup guide when settings expand', () => {
    const expiredSync = makeSyncHandle({
      status: 'expired',
      email: 'shop@gmail.com',
      config: {
        ...defaultGoogleContactsConfig(),
        clientId: '12345.apps.googleusercontent.com',
        connectedEmail: 'shop@gmail.com',
      },
    });

    const expiredHtml = renderToStaticMarkup(<GoogleContactsSyncPanel sync={expiredSync} notify={NOOP} />);
    expect(expiredHtml).toContain('Session expired · shop@gmail.com');
    expect(expiredHtml).toContain('Reconnect Google (1 click)');

    const setupHtml = renderToStaticMarkup(
      <GoogleContactsSyncPanel sync={makeSyncHandle()} notify={NOOP} defaultSettingsOpen defaultGuideOpen />,
    );
    expect(setupHtml).toContain('Set up Google Sync');
    expect(setupHtml).toContain('Google OAuth Web Client ID');
    expect(setupHtml).toContain('All Shop Contacts');
    expect(setupHtml).toContain('Google People API');
    expect(setupHtml).toContain('Authorized JavaScript origins');

    const scopeErrorSync = makeSyncHandle({
      status: 'error',
      email: 'hungrybirds319@gmail.com',
      error:
        'Contacts permission was not checked on Google sign-in. Click "Grant Contacts Permission", tick "See, edit, download, and permanently delete your contacts" (or Select all), and click Continue.',
      config: {
        ...defaultGoogleContactsConfig(),
        clientId: '12345.apps.googleusercontent.com',
        connectedEmail: 'hungrybirds319@gmail.com',
      },
    });
    const scopeErrorHtml = renderToStaticMarkup(<GoogleContactsSyncPanel sync={scopeErrorSync} notify={NOOP} />);
    expect(scopeErrorHtml).toContain('Grant Contacts Permission');
    expect(scopeErrorHtml).not.toContain('Sync Now');
  });
});
