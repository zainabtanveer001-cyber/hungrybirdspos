import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  HelpCircle,
  Link2,
  RefreshCw,
  Settings2,
  Unlink,
} from 'lucide-react';
import { isLikelyGoogleClientId, sanitizeGoogleClientId } from '../lib/googleContacts';
import type { GoogleContactsSyncHandle } from '../hooks/useGoogleContactsSync';

export function GoogleContactsSyncPanel({
  sync,
  notify,
  defaultSettingsOpen = false,
  defaultGuideOpen = false,
}: {
  sync: GoogleContactsSyncHandle;
  notify: (message: string) => void;
  defaultSettingsOpen?: boolean;
  defaultGuideOpen?: boolean;
}) {
  const [settingsOpen, setSettingsOpen] = useState(defaultSettingsOpen);
  const [guideOpen, setGuideOpen] = useState(defaultGuideOpen);
  const [clientIdEdit, setClientIdEdit] = useState<string | null>(null);
  const [labelEdit, setLabelEdit] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [copiedOrigin, setCopiedOrigin] = useState(false);

  const clientIdValue = clientIdEdit ?? sync.config.clientId;
  const labelValue = labelEdit ?? sync.config.labelName;
  const hasClientId = Boolean(sanitizeGoogleClientId(sync.config.clientId));
  const originUrl =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://your-pos-domain.vercel.app';

  const status = sync.status;
  const isBusy = sync.syncing || status === 'connecting';

  async function handleSaveSettings(connectAfterSave = false) {
    const cleanedId = sanitizeGoogleClientId(clientIdValue);
    if (cleanedId && !isLikelyGoogleClientId(cleanedId)) {
      notify('Client ID should look like "...apps.googleusercontent.com". Check Google Cloud Credentials.');
      return;
    }
    setSaving(true);
    try {
      await sync.updateConfig({
        clientId: cleanedId,
        labelName: labelValue.trim() || 'Hungry Birds Customers',
      });
      setClientIdEdit(null);
      setLabelEdit(null);
      notify('Google Contacts settings saved.');
      if (connectAfterSave && cleanedId) {
        await sync.connect(cleanedId);
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleCopyOrigin() {
    try {
      await navigator.clipboard.writeText(originUrl);
      setCopiedOrigin(true);
      notify(`Copied ${originUrl}`);
      setTimeout(() => setCopiedOrigin(false), 1800);
    } catch {
      notify(`Copy this origin manually: ${originUrl}`);
    }
  }

  const lastSyncedLabel = sync.config.lastSyncedAt
    ? new Date(sync.config.lastSyncedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : null;

  return (
    <section
      aria-label="Google Contacts Sync"
      className={`rounded-2xl border p-3.5 transition-colors ${
        status === 'expired'
          ? 'bg-amber-50/70 border-amber-300'
          : status === 'connected' || status === 'syncing'
            ? 'bg-emerald-50/50 border-emerald-200'
            : status === 'error'
              ? 'bg-red-50/50 border-red-200'
              : 'bg-[#eff6ff]/70 border-[#e0edff]'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold text-[#000000]">Google Contacts Sync</span>
            {status === 'connected' && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-semibold">
                <CheckCircle2 className="w-3 h-3" aria-hidden />
                Connected{sync.email ? ` · ${sync.email}` : ''}
              </span>
            )}
            {status === 'syncing' && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#eff6ff] text-[#2941e0] text-[11px] font-semibold">
                <RefreshCw className="w-3 h-3 animate-spin" aria-hidden />
                Syncing…
              </span>
            )}
            {status === 'connecting' && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#eff6ff] text-[#2941e0] text-[11px] font-semibold">
                Waiting for Google sign-in…
              </span>
            )}
            {status === 'expired' && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 text-[11px] font-semibold">
                <AlertTriangle className="w-3 h-3" aria-hidden />
                Session expired{sync.email ? ` · ${sync.email}` : ''}
              </span>
            )}
            {status === 'error' && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-100 text-red-800 text-[11px] font-semibold">
                <AlertTriangle className="w-3 h-3" aria-hidden />
                Sync issue
              </span>
            )}
            {status === 'disconnected' && (
              <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-white border border-[#d4d4d8] text-[#526066] text-[11px] font-medium">
                {hasClientId ? 'Ready to connect' : 'Setup required'}
              </span>
            )}
          </div>

          <p className="text-[11px] text-[#526066]">
            {sync.error ? (
              <span className="text-red-700 font-medium">{sync.error}</span>
            ) : lastSyncedLabel ? (
              <>
                Last sync {lastSyncedLabel}
                {sync.config.lastSyncSummary ? ` · ${sync.config.lastSyncSummary}` : ''}
                {status === 'connected' && sync.config.autoSyncEnabled
                  ? ` · Auto every ${Math.round(sync.config.pollIntervalSec / 60)} min`
                  : ''}
              </>
            ) : (
              '2-way sync between your shop Gmail Contacts & POS CRM (free browser sync, permanent CRM backup).'
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {!hasClientId && status === 'disconnected' && (
            <button
              type="button"
              onClick={() => {
                setSettingsOpen(true);
                setGuideOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-3 min-h-9 rounded-[10px] bg-[#2941e0] hover:bg-[#1e33bd] text-white text-xs font-semibold transition"
            >
              <Link2 className="w-3.5 h-3.5" aria-hidden /> Set up Google Sync
            </button>
          )}

          {hasClientId && status === 'disconnected' && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void sync.connect()}
              className="inline-flex items-center gap-1.5 px-3 min-h-9 rounded-[10px] bg-[#2941e0] hover:bg-[#1e33bd] text-white text-xs font-semibold transition disabled:opacity-60"
            >
              <Link2 className="w-3.5 h-3.5" aria-hidden /> Connect Google Contacts
            </button>
          )}

          {status === 'expired' && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void sync.reconnect()}
              className="inline-flex items-center gap-1.5 px-3 min-h-9 rounded-[10px] bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold transition disabled:opacity-60"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden /> Reconnect Google (1 click)
            </button>
          )}

          {(status === 'connected' || status === 'syncing' || status === 'error') &&
            (/permission|scope/i.test(sync.error || '') ? (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void sync.connect()}
                className="inline-flex items-center gap-1.5 px-3 min-h-9 rounded-[10px] bg-[#2941e0] hover:bg-[#1e33bd] text-white text-xs font-semibold transition disabled:opacity-60"
              >
                <Link2 className="w-3.5 h-3.5" aria-hidden /> Grant Contacts Permission
              </button>
            ) : (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void sync.syncNow(false)}
                className="inline-flex items-center gap-1.5 px-3 min-h-9 rounded-[10px] bg-[#047857] hover:bg-[#065f46] text-white text-xs font-semibold transition disabled:opacity-60"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${sync.syncing ? 'animate-spin' : ''}`} aria-hidden />
                {sync.syncing ? 'Syncing…' : 'Sync Now'}
              </button>
            ))}

          {(status === 'connected' || status === 'expired' || status === 'error') && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => sync.disconnect(true)}
              aria-label="Disconnect Google Contacts"
              className="inline-flex items-center gap-1 px-2.5 min-h-9 rounded-[10px] border border-[#788991] bg-white hover:bg-red-50 hover:border-red-300 hover:text-red-700 text-xs font-semibold text-[#273238] transition disabled:opacity-60"
            >
              <Unlink className="w-3.5 h-3.5" aria-hidden /> Disconnect
            </button>
          )}

          <button
            type="button"
            onClick={() => setSettingsOpen((prev) => !prev)}
            aria-expanded={settingsOpen}
            aria-label="Google Contacts Sync settings"
            className="inline-flex items-center gap-1 px-2.5 min-h-9 rounded-[10px] border border-[#788991] bg-white hover:bg-[#eff6ff] hover:border-[#2941e0] text-xs font-semibold text-[#273238] transition"
          >
            <Settings2 className="w-3.5 h-3.5" aria-hidden /> Settings
          </button>
        </div>
      </div>

      {settingsOpen && (
        <div className="mt-3 pt-3 border-t border-[#e0edff] space-y-3 text-xs">
          <div className="space-y-1">
            <label htmlFor="google-client-id-input" className="block font-semibold text-[#273238]">
              Google OAuth Web Client ID
            </label>
            <div className="flex flex-wrap gap-2">
              <input
                id="google-client-id-input"
                type="text"
                value={clientIdValue}
                onChange={(e) => setClientIdEdit(e.target.value)}
                placeholder="1234567890-abcdefg.apps.googleusercontent.com"
                className="flex-1 min-w-[220px] px-3 h-9 rounded-[10px] border border-[#788991] bg-white text-xs text-[#000000] focus:outline-none focus:ring-2 focus:ring-[#2941e0]"
              />
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveSettings(false)}
                className="px-3 h-9 rounded-[10px] border border-[#2941e0] bg-[#eff6ff] hover:bg-[#e0edff] text-[#2941e0] font-semibold transition disabled:opacity-60"
              >
                Save ID
              </button>
              {sanitizeGoogleClientId(clientIdValue) && status === 'disconnected' && (
                <button
                  type="button"
                  disabled={saving || isBusy}
                  onClick={() => void handleSaveSettings(true)}
                  className="px-3 h-9 rounded-[10px] bg-[#2941e0] hover:bg-[#1e33bd] text-white font-semibold transition disabled:opacity-60"
                >
                  Save & Connect
                </button>
              )}
            </div>
            <p className="text-[11px] text-[#526066]">
              Public Web Client ID only (no secret needed). Access stays in browser memory and clears on logout.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <span className="block font-semibold text-[#273238]">Which phone contacts to pull into POS?</span>
              <label className="flex items-start gap-2 p-2 rounded-[10px] bg-white border border-[#e0edff] cursor-pointer">
                <input
                  type="radio"
                  name="google-sync-scope"
                  checked={sync.config.syncScope === 'all'}
                  onChange={() => void sync.updateConfig({ syncScope: 'all' })}
                  className="mt-0.5 accent-[#2941e0]"
                />
                <span>
                  <strong className="block text-[#000000]">All Shop Contacts</strong>
                  <span className="text-[11px] text-[#526066]">
                    Pull every contact saved on your shop Gmail phone automatically.
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2 p-2 rounded-[10px] bg-white border border-[#e0edff] cursor-pointer">
                <input
                  type="radio"
                  name="google-sync-scope"
                  checked={sync.config.syncScope === 'label'}
                  onChange={() => void sync.updateConfig({ syncScope: 'label' })}
                  className="mt-0.5 accent-[#2941e0]"
                />
                <span>
                  <strong className="block text-[#000000]">Only &ldquo;{labelValue}&rdquo; label</strong>
                  <span className="text-[11px] text-[#526066]">
                    Keep personal phone contacts out of POS — sync only contacts with this label.
                  </span>
                </span>
              </label>
            </div>

            <div className="space-y-2">
              <div>
                <label htmlFor="google-label-input" className="block font-semibold text-[#273238] mb-1">
                  Google Contact Label for POS Customers
                </label>
                <div className="flex gap-2">
                  <input
                    id="google-label-input"
                    type="text"
                    value={labelValue}
                    onChange={(e) => setLabelEdit(e.target.value)}
                    placeholder="Hungry Birds Customers"
                    className="flex-1 px-3 h-9 rounded-[10px] border border-[#788991] bg-white text-xs text-[#000000] focus:outline-none focus:ring-2 focus:ring-[#2941e0]"
                  />
                  {labelEdit !== null && labelEdit !== sync.config.labelName && (
                    <button
                      type="button"
                      onClick={() => void handleSaveSettings(false)}
                      className="px-3 h-9 rounded-[10px] border border-[#788991] bg-white hover:bg-[#eff6ff] font-semibold"
                    >
                      Apply
                    </button>
                  )}
                </div>
              </div>

              <label className="flex items-center gap-2 text-[#273238] cursor-pointer">
                <input
                  type="checkbox"
                  checked={sync.config.autoSyncEnabled}
                  onChange={(e) => void sync.updateConfig({ autoSyncEnabled: e.target.checked })}
                  className="accent-[#2941e0]"
                />
                <span>Auto-sync every 2 minutes while connected</span>
              </label>

              <label className="flex items-center gap-2 text-[#273238] cursor-pointer">
                <input
                  type="checkbox"
                  checked={sync.config.autoPushOnCheckout}
                  onChange={(e) => void sync.updateConfig({ autoPushOnCheckout: e.target.checked })}
                  className="accent-[#2941e0]"
                />
                <span>Auto-push new checkout customers to Google Contacts</span>
              </label>
            </div>
          </div>

          <div className="pt-1">
            <button
              type="button"
              onClick={() => setGuideOpen((prev) => !prev)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#2941e0] hover:underline"
            >
              <HelpCircle className="w-3.5 h-3.5" aria-hidden />
              {guideOpen ? 'Hide free 1-time Google Cloud setup guide' : 'How to get your free Google Client ID (5 min, 1-time)'}
            </button>

            {guideOpen && (
              <div className="mt-2 p-3 rounded-xl bg-white border border-[#e0edff] space-y-2 text-[11px] text-[#273238]">
                <ol className="list-decimal list-inside space-y-1.5">
                  <li>
                    Open <strong>console.cloud.google.com</strong> (free account) → create or select a project → enable{' '}
                    <strong>Google People API</strong>.
                  </li>
                  <li>
                    Open <strong>Google Auth platform → Data Access</strong> → add{' '}
                    <code>https://www.googleapis.com/auth/contacts</code> and <strong>Audience</strong> → add your shop Gmail
                    under <strong>Test users</strong>. On Google sign-in, always tick the Contacts permission checkbox before clicking{' '}
                    <strong>Continue</strong>.
                  </li>
                  <li>
                    Open <strong>Clients / Credentials</strong> → <strong>Create OAuth client ID</strong> → Application type{' '}
                    <strong>Web application</strong>.
                  </li>
                  <li>
                    Under <strong>Authorized JavaScript origins</strong>, add your POS URL below, click{' '}
                    <strong>Create</strong>, and paste the generated <strong>Client ID</strong> above:
                    <div className="mt-1.5 flex flex-wrap items-center gap-2">
                      <code className="px-2 py-1 rounded bg-[#eff6ff] border border-[#e0edff] text-[#2941e0] font-mono">
                        {originUrl}
                      </code>
                      <button
                        type="button"
                        onClick={() => void handleCopyOrigin()}
                        className="inline-flex items-center gap-1 px-2.5 h-7 rounded-lg border border-[#788991] bg-white hover:bg-[#eff6ff] text-[11px] font-semibold"
                      >
                        {copiedOrigin ? <Check className="w-3 h-3 text-emerald-700" aria-hidden /> : <Copy className="w-3 h-3" aria-hidden />}
                        {copiedOrigin ? 'Copied' : 'Copy origin'}
                      </button>
                    </div>
                  </li>
                </ol>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
