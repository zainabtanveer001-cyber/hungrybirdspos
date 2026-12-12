import { describe, expect, it } from 'vitest';
import {
  PIN_PROTECTED_SCREENS,
  SIDEBAR_PIN_LOCKED_LABELS,
  getPinPromptForScreen,
  isSidebarItemPinLocked,
  requiresOwnerPinForScreen,
} from '../src/lib/pinProtectedScreens';
import type { PinProtectedScreen } from '../src/lib/pinProtectedScreens';
import type { UserRole } from '../src/lib/db/types';

const PROTECTED_SCREENS: PinProtectedScreen[] = [
  'salesAnalytics',
  'profitLoss',
  'shiftSummary',
  'expenses',
];
const ALL_ROLES: UserRole[] = ['OWNER', 'MANAGER', 'CASHIER', 'WAITER'];

describe('pinProtectedScreens policy helpers (Slice 52)', () => {
  it('requires Owner PIN for all 4 protected financial screens across every role including OWNER', () => {
    for (const screen of PROTECTED_SCREENS) {
      for (const role of ALL_ROLES) {
        expect(requiresOwnerPinForScreen(screen, role)).toBe(true);
      }
      expect(getPinPromptForScreen(screen)).toContain(PIN_PROTECTED_SCREENS[screen].label);
      expect(getPinPromptForScreen(screen).toLowerCase()).toContain('owner pin');
    }
  });

  it('marks strictly the 4 protected Sidebar items as PIN-locked and leaves Blind cash close & others unlocked', () => {
    expect(SIDEBAR_PIN_LOCKED_LABELS.size).toBe(4);
    expect(isSidebarItemPinLocked('Sales analytics')).toBe(true);
    expect(isSidebarItemPinLocked('Profit & loss')).toBe(true);
    expect(isSidebarItemPinLocked('Shift summary')).toBe(true);
    expect(isSidebarItemPinLocked('Expenses')).toBe(true);

    expect(isSidebarItemPinLocked('Blind cash close')).toBe(false);
    expect(isSidebarItemPinLocked('Inventory')).toBe(false);
    expect(isSidebarItemPinLocked('Admin settings')).toBe(false);
    expect(isSidebarItemPinLocked('Counter & menu')).toBe(false);
  });
});
