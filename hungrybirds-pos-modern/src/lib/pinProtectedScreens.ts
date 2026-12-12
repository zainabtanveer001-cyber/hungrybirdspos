import type { UserRole } from './db/types';

export type PinProtectedScreen = 'salesAnalytics' | 'profitLoss' | 'shiftSummary' | 'expenses';

export interface PinProtectedScreenMeta {
  id: PinProtectedScreen;
  label: string;
  sidebarLabel: string;
  prompt: string;
  auditAction: string;
}

export const PIN_PROTECTED_SCREENS: Record<PinProtectedScreen, PinProtectedScreenMeta> = {
  salesAnalytics: {
    id: 'salesAnalytics',
    label: 'Sales Analytics',
    sidebarLabel: 'Sales analytics',
    prompt: 'Enter the Owner PIN to open Sales Analytics.',
    auditAction: 'PIN_UNLOCK_ANALYTICS',
  },
  profitLoss: {
    id: 'profitLoss',
    label: 'Profit & Loss',
    sidebarLabel: 'Profit & loss',
    prompt: 'Enter the Owner PIN to open Profit & Loss.',
    auditAction: 'PIN_UNLOCK_PNL',
  },
  shiftSummary: {
    id: 'shiftSummary',
    label: 'Shift Summary',
    sidebarLabel: 'Shift summary',
    prompt: 'Enter the Owner PIN to open Shift Summary.',
    auditAction: 'PIN_UNLOCK_SHIFT_SUMMARY',
  },
  expenses: {
    id: 'expenses',
    label: 'Expenses',
    sidebarLabel: 'Expenses',
    prompt: 'Enter the Owner PIN to open Expenses.',
    auditAction: 'PIN_UNLOCK_EXPENSES',
  },
};

export const SIDEBAR_PIN_LOCKED_LABELS: ReadonlySet<string> = new Set(
  Object.values(PIN_PROTECTED_SCREENS).map((meta) => meta.sidebarLabel),
);

/** Returns the Owner PIN authorization prompt for the given financial screen. */
export function getPinPromptForScreen(screen: PinProtectedScreen): string {
  return PIN_PROTECTED_SCREENS[screen].prompt;
}

/** Requires the Owner PIN on every open for every role (including OWNER) on shared POS terminals. */
export function requiresOwnerPinForScreen(_screen: PinProtectedScreen, _role: UserRole): boolean {
  return true;
}

/** True when a Sidebar nav item label represents one of the Owner-PIN-locked screens. */
export function isSidebarItemPinLocked(label: string): boolean {
  return SIDEBAR_PIN_LOCKED_LABELS.has(label);
}
