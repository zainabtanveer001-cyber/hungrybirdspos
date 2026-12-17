import { useEffect, useState } from 'react';
import { getOpeningCash, setOpeningCash } from '../lib/shift';
import { isSyncEnabled, syncShiftState } from '../lib/sync';
import { logAudit } from '../lib/audit';
import { formatAmount } from '../lib/format';
import { useLive } from '../lib/useLive';
import { Modal } from './Modal';
import { OwnerPinModal } from './OwnerPinModal';
import type { UserRole } from '../lib/db/types';

export function OpeningCashModal({ username, role = 'OWNER', onClose, notify }: {
  username: string;
  role?: UserRole;
  onClose: () => void;
  notify: (message: string) => void;
}) {
  const liveFloat = useLive(() => getOpeningCash(), []);
  const [draftAmount, setDraftAmount] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [pinPrompt, setPinPrompt] = useState(false);

  const loaded = liveFloat !== undefined;
  const existingFloat = liveFloat ?? 0;
  const amount = draftAmount ?? (loaded ? String(existingFloat) : '');

  useEffect(() => {
    if (isSyncEnabled()) {
      void syncShiftState();
    }
  }, []);

  async function persistOpeningCash(value: number) {
    if (saving) return;
    setSaving(true);
    try {
      const saved = await setOpeningCash(value, username);
      await logAudit('OPENING_CASH_SET', `Opening cash set to ${saved}`, username);
      notify(`Opening cash set to ${formatAmount(saved)}.`);
      onClose();
    } finally {
      setSaving(false);
    }
  }

  async function save() {
    const value = Number(amount);
    if (!Number.isFinite(value) || value < 0) {
      notify('Enter a valid non-negative opening cash amount.');
      return;
    }
    if (role !== 'OWNER' && existingFloat > 0) {
      setPinPrompt(true);
      return;
    }
    await persistOpeningCash(value);
  }

  return (
    <>
      <Modal title="Opening Cash" onClose={onClose}>
        <div className="space-y-3">
          <p className="text-[11px] text-gray-500">
            Cash counted into the drawer at the start of this shift. It is added to the expected drawer
            total in the shift summary.
          </p>
          <label className="block">
            <span className="block text-[10px] font-bold uppercase tracking-wide text-gray-600 mb-1">Amount in drawer</span>
            <input
              type="number"
              min={0}
              step="0.01"
              value={amount}
              disabled={!loaded || saving}
              onChange={(e) => setDraftAmount(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !saving) void save();
              }}
              aria-label="Opening cash amount"
              className="w-full p-3 text-lg font-black tabular-nums ring-1 ring-gray-200 rounded-xl bg-gray-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-500"
            />
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} disabled={saving} className="px-3 py-2 rounded-xl text-xs font-bold bg-gray-100 text-gray-700 hover:bg-gray-200 disabled:opacity-50">
              Cancel
            </button>
            <button type="button" onClick={() => void save()} disabled={!loaded || saving} className="px-4 py-2 rounded-xl text-xs font-bold bg-teal-600 text-white hover:bg-teal-700 disabled:opacity-50">
              {saving ? 'Saving & syncing…' : 'Save Opening Cash'}
            </button>
          </div>
        </div>
      </Modal>
      {pinPrompt && (
        <OwnerPinModal
          action="Enter the owner PIN to change an existing shift opening cash float."
          onClose={() => setPinPrompt(false)}
          onAuthorized={() => {
            setPinPrompt(false);
            void persistOpeningCash(Number(amount));
          }}
        />
      )}
    </>
  );
}
