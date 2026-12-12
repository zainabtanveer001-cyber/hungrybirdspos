import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/useLive', () => ({
  useLive: () => 0,
}));

import { Sidebar } from '../src/components/Sidebar';
import type { UserRole } from '../src/lib/db/types';

const NOOP = () => {};

function renderSidebar(role: UserRole): string {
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
    />,
  );
}

describe('Sidebar Owner PIN lock indicators (Slice 52)', () => {
  it('shows Owner PIN lock markers on Sales analytics, Profit & loss, Expenses, and Shift summary for OWNER', () => {
    const html = renderSidebar('OWNER');
    const lockedCount = (html.match(/data-pin-locked="true"/g) ?? []).length;
    expect(lockedCount).toBe(4);

    for (const label of ['Sales analytics', 'Profit &amp; loss', 'Expenses', 'Shift summary']) {
      const idx = html.indexOf(label);
      expect(idx).toBeGreaterThan(-1);
      const btnSlice = html.slice(html.lastIndexOf('<button', idx), html.indexOf('</button>', idx));
      expect(btnSlice).toContain('data-pin-locked="true"');
      expect(btnSlice).toContain('Owner PIN required');
    }

    const blindIdx = html.indexOf('Blind cash close');
    expect(blindIdx).toBeGreaterThan(-1);
    const blindBtn = html.slice(html.lastIndexOf('<button', blindIdx), html.indexOf('</button>', blindIdx));
    expect(blindBtn).not.toContain('data-pin-locked="true"');
  });

  it('shows Owner PIN lock markers on Expenses and Shift summary for MANAGER while leaving Blind cash close unlocked', () => {
    const html = renderSidebar('MANAGER');
    const lockedCount = (html.match(/data-pin-locked="true"/g) ?? []).length;
    expect(lockedCount).toBe(2);
    expect(html).not.toContain('Sales analytics');
    expect(html).not.toContain('Profit &amp; loss');
    expect(html).toContain('Blind cash close');
  });

  it('shows zero Owner PIN lock badges for CASHIER while keeping Blind cash close visible', () => {
    const html = renderSidebar('CASHIER');
    expect(html).not.toContain('data-pin-locked="true"');
    expect(html).toContain('Blind cash close');
  });
});
