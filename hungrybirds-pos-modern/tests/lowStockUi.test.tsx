import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InventoryItem, UserRole } from '../src/lib/db/types';

const fixtures = vi.hoisted(() => ({
  inventory: [] as InventoryItem[],
  threshold: 5,
}));

vi.mock('../src/lib/useLive', () => ({
  useLive: (querier: () => unknown) => {
    const src = querier.toString();
    if (src.includes('.inventory')) return fixtures.inventory;
    if (src.includes('getLowStockThreshold')) return fixtures.threshold;
    if (src.includes('buildShiftReport')) return null;
    if (src.includes('getClosedShiftReports')) return [];
    return 0;
  },
}));

import { InventoryModal } from '../src/components/InventoryModal';
import { LiveStockPanel } from '../src/components/LiveStockPanel';
import { LowStockBanner } from '../src/components/LowStockBanner';
import { Sidebar } from '../src/components/Sidebar';

const NOOP = () => {};

function renderSidebar(role: UserRole, lowStockCount = 0): string {
  return renderToStaticMarkup(
    <Sidebar
      role={role}
      username={role.toLowerCase()}
      open={false}
      onClose={NOOP}
      onSignOut={NOOP}
      onOpenHeldOrders={NOOP}
      onOpenDeliveries={NOOP}
      onOpenCustomers={NOOP}
      onOpenSalesHistory={NOOP}
      onOpenInventory={NOOP}
      onOpenSuppliers={NOOP}
      onOpenExpenses={NOOP}
      onOpenAnalytics={NOOP}
      onOpenPnl={NOOP}
      onOpenStaff={NOOP}
      onOpenOpeningCash={NOOP}
      onOpenShiftSummary={NOOP}
      onOpenBlindClose={NOOP}
      onOpenActivityLog={NOOP}
      onOpenPrinter={NOOP}
      onOpenAdmin={NOOP}
      onOpenOnlineOrders={NOOP}
      lowStockCount={lowStockCount}
    />,
  );
}

describe('Low-stock visual alerts across Sidebar, Banner, InventoryModal, and LiveStockPanel (Slice 53)', () => {
  beforeEach(() => {
    fixtures.threshold = 5;
    fixtures.inventory = [
      { id: 'inv-pepsi', name: 'Pepsi 345ml', stock: 0, unit: 'pcs', cost: 80 },
      { id: 'inv-chicken', name: 'Chicken Breast', stock: 2.5, unit: 'kg', cost: 650 },
      { id: 'inv-oil', name: 'Cooking Oil', stock: 5, unit: 'L', cost: 520 },
    ];
  });

  it('highlights Inventory in red with the exact low-stock count for Owner & Manager, and stays normal at 0', () => {
    for (const role of ['OWNER', 'MANAGER'] as const) {
      const redHtml = renderSidebar(role, 2);
      const invIdx = redHtml.indexOf('Inventory');
      expect(invIdx).toBeGreaterThan(-1);
      const btn = redHtml.slice(redHtml.lastIndexOf('<button', invIdx), redHtml.indexOf('</button>', invIdx));
      expect(btn).toContain('data-low-stock-alert="true"');
      expect(btn).toContain('bg-red-50 text-red-700');
      expect(btn).toContain('bg-red-600 text-white');
      expect(btn).toContain('>2<');

      const normalHtml = renderSidebar(role, 0);
      const normalIdx = normalHtml.indexOf('Inventory');
      const normalBtn = normalHtml.slice(
        normalHtml.lastIndexOf('<button', normalIdx),
        normalHtml.indexOf('</button>', normalIdx),
      );
      expect(normalBtn).not.toContain('data-low-stock-alert="true"');
      expect(normalBtn).not.toContain('bg-red-600');
    }

    const cashierHtml = renderSidebar('CASHIER', 2);
    expect(cashierHtml).not.toContain('Inventory');
    expect(cashierHtml).not.toContain('data-low-stock-alert="true"');
  });

  it('renders LowStockBanner with exact count, out-of-stock chip, specific low items, and hides when empty', () => {
    const lowOnly = fixtures.inventory.slice(0, 2);
    const html = renderToStaticMarkup(
      <LowStockBanner items={lowOnly} threshold={5} onOpenInventory={NOOP} />,
    );
    expect(html).toContain('2 stocks low (below 5)');
    expect(html).toContain('1 out of stock');
    expect(html).toContain('Pepsi 345ml');
    expect(html).toContain('0 pcs (Out)');
    expect(html).toContain('Chicken Breast');
    expect(html).toContain('2.5 kg');
    expect(html).toContain('Open Inventory');

    const emptyHtml = renderToStaticMarkup(
      <LowStockBanner items={[]} threshold={5} onOpenInventory={NOOP} />,
    );
    expect(emptyHtml).toBe('');
  });

  it('renders red alert summary, Low Stock filter pills, and OUT OF STOCK / LOW (< 5) badges inside InventoryModal', () => {
    const html = renderToStaticMarkup(<InventoryModal onClose={NOOP} notify={NOOP} />);

    expect(html).toContain('2 low stock items (below 5)');
    expect(html).toContain('1 out of stock');
    expect(html).toContain('Pepsi 345ml (0 pcs — Out)');
    expect(html).toContain('Chicken Breast (2.5 kg)');
    expect(html).toContain('All (3)');
    expect(html).toContain('Low Stock (2)');
    expect(html).toContain('OUT OF STOCK');
    expect(html).toContain('LOW (&lt; 5)');
    expect(html).not.toContain('Cooking Oil (5 L)');

    const lowFilterOnlyHtml = renderToStaticMarkup(
      <InventoryModal onClose={NOOP} notify={NOOP} initialFilter="low" />,
    );
    expect(lowFilterOnlyHtml).toContain('aria-label="Cooking Oil name"'.replace('Cooking Oil', 'Pepsi 345ml'));
    expect(lowFilterOnlyHtml).not.toContain('aria-label="Cooking Oil name"');
  });

  it('displays compact red count badge in LiveStockPanel header for managers even before PIN unlock', () => {
    const html = renderToStaticMarkup(
      <LiveStockPanel canManage username="manager" onManage={NOOP} />,
    );
    expect(html).toContain('2 low');
    expect(html).toContain('bg-red-600 text-white');
    expect(html).toContain('Stock Protected');
  });

  it('renders per-ingredient Warn below inputs and custom LOW (< N) labels across InventoryModal and LowStockBanner', () => {
    fixtures.inventory = [
      { id: 'inv-buns', name: 'Burger Buns', stock: 20, unit: 'pcs', cost: 25, lowStockThreshold: 25 },
      { id: 'inv-oil', name: 'Cooking Oil', stock: 5, unit: 'L', cost: 520 },
    ];

    const modalHtml = renderToStaticMarkup(<InventoryModal onClose={NOOP} notify={NOOP} />);
    expect(modalHtml).toContain('Default warn below');
    expect(modalHtml).toContain('aria-label="New ingredient lowStockThreshold"');
    expect(modalHtml).toContain('aria-label="Burger Buns lowStockThreshold"');
    expect(modalHtml).toContain('placeholder="Default (5)"');
    expect(modalHtml).toContain('LOW (&lt; 25)');
    expect(modalHtml).toContain('Low Stock (1)');

    const bannerHtml = renderToStaticMarkup(
      <LowStockBanner items={[fixtures.inventory[0]]} threshold={5} onOpenInventory={NOOP} />,
    );
    expect(bannerHtml).toContain('1 stock low');
    expect(bannerHtml).not.toContain('(below 5)');
    expect(bannerHtml).toContain('Burger Buns');
    expect(bannerHtml).toContain('20 pcs (&lt; 25)');
  });
});
