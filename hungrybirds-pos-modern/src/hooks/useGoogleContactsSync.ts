import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { logAudit } from '../lib/audit';
import {
  connectGoogleContacts,
  defaultGoogleContactsConfig,
  disconnectGoogleContacts,
  getActiveGoogleToken,
  getGoogleContactsConfig,
  getGoogleSessionSnapshot,
  GoogleAuthExpiredError,
  runGoogleContactsSync,
  saveGoogleContactsConfig,
  subscribeGoogleSession,
  syncSingleCustomerToGoogle,
} from '../lib/googleContacts';
import type {
  GoogleContactsConfig,
  GoogleContactsSyncStatus,
  GoogleSyncPassResult,
} from '../lib/googleContacts';

export interface GoogleContactsSyncHandle {
  enabled: boolean;
  status: GoogleContactsSyncStatus;
  config: GoogleContactsConfig;
  email?: string;
  expiresAt?: number;
  error?: string;
  lastResult: GoogleSyncPassResult | null;
  syncing: boolean;
  connect: (overrideClientId?: string) => Promise<void>;
  reconnect: () => Promise<void>;
  disconnect: (revoke?: boolean) => void;
  syncNow: (forceFull?: boolean) => Promise<GoogleSyncPassResult | null>;
  updateConfig: (patch: Partial<GoogleContactsConfig>) => Promise<GoogleContactsConfig>;
  pushCustomer: (phone: string | undefined) => Promise<void>;
}

function formatSyncNotification(result: GoogleSyncPassResult): string {
  const parts: string[] = [];
  if (result.pulledAdded > 0) parts.push(`+${result.pulledAdded} added from phone`);
  if (result.pulledUpdated > 0) parts.push(`${result.pulledUpdated} updated from phone`);
  if (result.pushedCreated > 0) parts.push(`+${result.pushedCreated} saved to Google`);
  if (result.remainingToPush > 0) parts.push(`${result.remainingToPush} waiting for next sync`);
  return parts.length > 0
    ? `Google Contacts synced: ${parts.join(', ')}.`
    : 'Google Contacts are up to date.';
}

/**
 * Coordinates interactive Google Contacts OAuth, 2-minute foreground auto-polling,
 * and automatic single-customer pushes on checkout / CRM edits.
 */
export function useGoogleContactsSync(
  enabled: boolean,
  username: string,
  notify: (message: string) => void,
): GoogleContactsSyncHandle {
  const sessionSnap = useSyncExternalStore(
    subscribeGoogleSession,
    getGoogleSessionSnapshot,
    getGoogleSessionSnapshot,
  );
  const [config, setConfig] = useState<GoogleContactsConfig>(defaultGoogleContactsConfig);
  const [lastResult, setLastResult] = useState<GoogleSyncPassResult | null>(null);
  const inFlightRef = useRef(false);
  const lastSyncMsRef = useRef(0);

  useEffect(() => {
    let active = true;
    if (!enabled) return;
    getGoogleContactsConfig()
      .then((loaded) => {
        if (active) setConfig(loaded);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [enabled]);

  const runSync = useCallback(
    async (forceFull = false, quiet = false): Promise<GoogleSyncPassResult | null> => {
      if (!enabled || inFlightRef.current) return null;
      if (!getActiveGoogleToken()) {
        if (!quiet) notify('Connect or reconnect Google Contacts first.');
        return null;
      }

      inFlightRef.current = true;
      try {
        const result = await runGoogleContactsSync({ forceFull });
        lastSyncMsRef.current = Date.now();
        setLastResult(result);
        const refreshed = await getGoogleContactsConfig().catch(() => null);
        if (refreshed) setConfig(refreshed);

        const changed = result.pulledAdded + result.pulledUpdated + result.pushedCreated;
        if (!quiet || changed > 0) {
          void logAudit(
            'CONTACTS_SYNCED',
            `Google Contacts synced (+${result.pulledAdded} pulled, ${result.pulledUpdated} updated, +${result.pushedCreated} pushed)`,
            username,
          );
          notify(formatSyncNotification(result));
        }
        return result;
      } catch (err) {
        if (err instanceof GoogleAuthExpiredError) {
          if (!quiet) notify(err.message);
        } else if (!quiet) {
          notify(err instanceof Error ? err.message : 'Google Contacts sync failed.');
        }
        return null;
      } finally {
        inFlightRef.current = false;
      }
    },
    [enabled, notify, username],
  );

  const connect = useCallback(
    async (overrideClientId?: string) => {
      if (!enabled) return;
      try {
        const currentCfg =
          overrideClientId !== undefined
            ? await saveGoogleContactsConfig({ clientId: overrideClientId })
            : await getGoogleContactsConfig();
        setConfig(currentCfg);

        const authRes = await connectGoogleContacts({
          clientId: currentCfg.clientId,
          prompt: currentCfg.connectedEmail ? 'consent' : 'select_account consent',
          loginHint: currentCfg.connectedEmail,
        });
        const reloaded = await getGoogleContactsConfig().catch(() => currentCfg);
        setConfig(reloaded);
        notify(`Connected Google Contacts${authRes.email ? ` (${authRes.email})` : ''}. Syncing…`);
        await runSync(false, false);
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Could not connect Google Contacts.');
      }
    },
    [enabled, notify, runSync],
  );

  const reconnect = useCallback(async () => {
    if (!enabled) return;
    try {
      const currentCfg = await getGoogleContactsConfig();
      setConfig(currentCfg);
      await connectGoogleContacts({
        clientId: currentCfg.clientId,
        prompt: '',
        loginHint: currentCfg.connectedEmail,
      });
      const reloaded = await getGoogleContactsConfig().catch(() => currentCfg);
      setConfig(reloaded);
      await runSync(false, false);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not reconnect Google Contacts.');
    }
  }, [enabled, notify, runSync]);

  const disconnect = useCallback(
    (revoke = true) => {
      disconnectGoogleContacts(revoke);
      setLastResult(null);
      if (revoke) notify('Google Contacts disconnected.');
    },
    [notify],
  );

  const updateConfig = useCallback(
    async (patch: Partial<GoogleContactsConfig>): Promise<GoogleContactsConfig> => {
      const saved = await saveGoogleContactsConfig(patch);
      setConfig(saved);
      return saved;
    },
    [],
  );

  const pushCustomer = useCallback(
    async (phone: string | undefined): Promise<void> => {
      if (!enabled || !phone || !getActiveGoogleToken()) return;
      try {
        await syncSingleCustomerToGoogle(phone);
      } catch (err) {
        if (err instanceof GoogleAuthExpiredError) {
          notify('Google session expired — reconnect in Customer CRM to resume auto-sync.');
        } else {
          console.warn('Google contact auto-push failed:', err);
        }
      }
    },
    [enabled, notify],
  );

  // 2-minute foreground auto-sync & smooth token expiry transition
  useEffect(() => {
    if (!enabled || sessionSnap.status !== 'connected') return;

    const pollMs = Math.max(30, config.pollIntervalSec) * 1000;
    const pollTimer = config.autoSyncEnabled
      ? setInterval(() => {
          if (typeof document === 'undefined' || document.visibilityState === 'visible') {
            void runSync(false, true);
          }
        }, pollMs)
      : null;

    const expiryTimer = setInterval(() => {
      getActiveGoogleToken();
    }, 30_000);

    function onVisibilityChange() {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        if (config.autoSyncEnabled && Date.now() - lastSyncMsRef.current >= pollMs) {
          void runSync(false, true);
        } else {
          getActiveGoogleToken();
        }
      }
    }

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    return () => {
      if (pollTimer) clearInterval(pollTimer);
      clearInterval(expiryTimer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [enabled, sessionSnap.status, config.autoSyncEnabled, config.pollIntervalSec, runSync]);

  return {
    enabled,
    status: sessionSnap.status,
    config,
    email: sessionSnap.email || config.connectedEmail,
    expiresAt: sessionSnap.expiresAt,
    error: sessionSnap.error,
    lastResult,
    syncing: sessionSnap.status === 'syncing',
    connect,
    reconnect,
    disconnect,
    syncNow: (forceFull = false) => runSync(forceFull, false),
    updateConfig,
    pushCustomer,
  };
}
