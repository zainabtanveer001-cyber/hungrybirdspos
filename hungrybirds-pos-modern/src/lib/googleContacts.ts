import { db } from './db';
import { findCustomerByCanonicalPhone } from './customers';
import { canonicalPhoneDigits } from './orderSearch';
import {
  formatPosCustomerPhone,
  importPhoneContactsToDb,
  toGooglePhoneFormat,
} from './phoneContacts';
import type { ExternalContactInput } from './phoneContacts';
import type { Customer } from './db/types';

export const GOOGLE_CONTACTS_CONFIG_KEY = 'googleContactsConfig';
export const GOOGLE_CONTACTS_STATE_KEY = 'googleContacts.syncState';
export const DEFAULT_GOOGLE_LABEL = 'Hungry Birds Customers';
export const DEFAULT_POLL_INTERVAL_SEC = 120;
export const MAX_PUSH_PER_SYNC_PASS = 40;
export const GOOGLE_GSI_SCRIPT_URL = 'https://accounts.google.com/gsi/client';
export const GOOGLE_PEOPLE_BASE_URL = 'https://people.googleapis.com/v1';
export const GOOGLE_CONTACTS_REQUIRED_SCOPE = 'https://www.googleapis.com/auth/contacts';
export const GOOGLE_CONTACTS_SCOPES = `${GOOGLE_CONTACTS_REQUIRED_SCOPE} https://www.googleapis.com/auth/userinfo.email`;
export const GOOGLE_SCOPE_MISSING_MESSAGE =
  'Contacts permission was not checked on Google sign-in. Click "Grant Contacts Permission", tick "See, edit, download, and permanently delete your contacts" (or Select all), and click Continue.';

/** Verifies Google's granted OAuth scope string contains full Contacts access. */
export function hasGrantedContactsScope(scopeStr: string | undefined): boolean {
  if (!scopeStr) return false;
  return scopeStr
    .split(/\s+/)
    .map((s) => s.trim())
    .includes(GOOGLE_CONTACTS_REQUIRED_SCOPE);
}

/** Detects Google People API HTTP 403 errors caused by missing Contacts OAuth scope. */
export function isInsufficientScopeError(status: number, payload: unknown): boolean {
  if (status !== 403 || !payload || typeof payload !== 'object') return false;
  const err = (payload as { error?: { message?: unknown; status?: unknown; details?: unknown[] } }).error;
  if (!err || typeof err !== 'object') return false;
  const message = typeof err.message === 'string' ? err.message : '';
  if (/insufficient authentication scopes/i.test(message)) return true;
  if (typeof err.status === 'string' && err.status === 'PERMISSION_DENIED') {
    const detailsText = Array.isArray(err.details) ? JSON.stringify(err.details) : '';
    if (/ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficient.*scope/i.test(detailsText)) return true;
  }
  return false;
}

export type GoogleContactsSyncStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'syncing'
  | 'expired'
  | 'error';

export interface GoogleContactsConfig {
  clientId: string;
  connectedEmail?: string;
  syncScope: 'all' | 'label';
  labelName: string;
  autoSyncEnabled: boolean;
  pollIntervalSec: number;
  autoPushOnCheckout: boolean;
  lastSyncedAt?: string;
  lastSyncSummary?: string;
}

export interface GoogleContactsLocalState {
  syncToken?: string;
  groupResourceName?: string;
  scopeKey?: string;
}

export interface GoogleSessionSnapshot {
  status: GoogleContactsSyncStatus;
  email?: string;
  expiresAt?: number;
  error?: string;
}

export interface GoogleSyncPassResult {
  pulledAdded: number;
  pulledUpdated: number;
  pushedCreated: number;
  pushedUpdated: number;
  remainingToPush: number;
  skipped: number;
  fullResync: boolean;
  syncedAt: string;
}

export class GoogleAuthExpiredError extends Error {
  constructor(message = 'Google session expired. Click Reconnect Google (1 click) to continue.') {
    super(message);
    this.name = 'GoogleAuthExpiredError';
  }
}

interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number | string;
  scope?: string;
  error?: string;
  error_description?: string;
}

interface GoogleTokenError {
  type?: string;
  message?: string;
}

interface GoogleTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string; hint?: string }) => void;
}

interface GoogleOAuthGlobal {
  accounts?: {
    oauth2?: {
      initTokenClient: (config: {
        client_id: string;
        scope: string;
        hint?: string;
        callback: (resp: GoogleTokenResponse) => void;
        error_callback?: (err: GoogleTokenError) => void;
      }) => GoogleTokenClient;
      revoke?: (token: string, done?: () => void) => void;
    };
  };
}

declare global {
  interface Window {
    google?: GoogleOAuthGlobal;
  }
}

// --- In-memory OAuth session (never written to IndexedDB, localStorage, or Firestore) ---

let activeTokenSession: {
  accessToken: string;
  expiresAt: number;
  email?: string;
} | null = null;

let sessionStatus: GoogleContactsSyncStatus = 'disconnected';
let sessionEmail: string | undefined;
let sessionError: string | undefined;
const sessionListeners = new Set<() => void>();
let gsiLoadPromise: Promise<void> | null = null;
let cachedSnapshot: GoogleSessionSnapshot = { status: 'disconnected' };

function refreshCachedSnapshot(): void {
  cachedSnapshot = {
    status: sessionStatus,
    ...(sessionEmail ? { email: sessionEmail } : {}),
    ...(activeTokenSession?.expiresAt ? { expiresAt: activeTokenSession.expiresAt } : {}),
    ...(sessionError ? { error: sessionError } : {}),
  };
}

function emitSessionChange(): void {
  refreshCachedSnapshot();
  for (const listener of sessionListeners) {
    listener();
  }
}

function setSessionState(
  status: GoogleContactsSyncStatus,
  opts?: { email?: string; error?: string },
): void {
  sessionStatus = status;
  if (opts?.email !== undefined) sessionEmail = opts.email;
  sessionError = opts?.error;
  emitSessionChange();
}

export function subscribeGoogleSession(listener: () => void): () => void {
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}

export function getGoogleSessionSnapshot(): GoogleSessionSnapshot {
  if (activeTokenSession && Date.now() >= activeTokenSession.expiresAt - 5_000) {
    activeTokenSession = null;
    if (sessionStatus === 'connected' || sessionStatus === 'syncing') {
      setSessionState('expired', { error: undefined });
    }
  }
  return cachedSnapshot;
}

export function getActiveGoogleToken(): string | null {
  if (!activeTokenSession) return null;
  if (Date.now() >= activeTokenSession.expiresAt - 5_000) {
    activeTokenSession = null;
    setSessionState('expired', { error: undefined });
    return null;
  }
  return activeTokenSession.accessToken;
}

/** Test / runtime helper to seed or clear the in-memory session without calling Google UI. */
export function setInMemoryGoogleSession(
  session: { accessToken: string; expiresAt: number; email?: string } | null,
): void {
  activeTokenSession = session;
  if (!session) {
    setSessionState('disconnected', { email: undefined, error: undefined });
  } else if (Date.now() >= session.expiresAt) {
    activeTokenSession = null;
    setSessionState('expired', { email: session.email, error: undefined });
  } else {
    setSessionState('connected', { email: session.email, error: undefined });
  }
}

export function markGoogleSessionExpired(message?: string): void {
  activeTokenSession = null;
  setSessionState('expired', { error: message });
}

// --- Config & Local Incremental Sync Cursor ---

export function sanitizeGoogleClientId(raw: string | undefined): string {
  return String(raw || '').trim();
}

export function isLikelyGoogleClientId(raw: string | undefined): boolean {
  const clean = sanitizeGoogleClientId(raw);
  return clean.length >= 12 && /\.apps\.googleusercontent\.com$/i.test(clean);
}

function envDefaultClientId(): string {
  try {
    return sanitizeGoogleClientId((import.meta as { env?: Record<string, unknown> }).env?.VITE_GOOGLE_CLIENT_ID as string | undefined);
  } catch {
    return '';
  }
}

export function defaultGoogleContactsConfig(): GoogleContactsConfig {
  return {
    clientId: envDefaultClientId(),
    syncScope: 'all',
    labelName: DEFAULT_GOOGLE_LABEL,
    autoSyncEnabled: true,
    pollIntervalSec: DEFAULT_POLL_INTERVAL_SEC,
    autoPushOnCheckout: true,
  };
}

export async function getGoogleContactsConfig(): Promise<GoogleContactsConfig> {
  const defaults = defaultGoogleContactsConfig();
  if (typeof db.settings?.get !== 'function') return defaults;
  const row = await db.settings.get(GOOGLE_CONTACTS_CONFIG_KEY);
  const raw = (row?.value && typeof row.value === 'object' ? row.value : {}) as Partial<GoogleContactsConfig>;
  return {
    ...defaults,
    ...raw,
    clientId: sanitizeGoogleClientId(raw.clientId) || defaults.clientId,
    syncScope: raw.syncScope === 'label' ? 'label' : 'all',
    labelName: String(raw.labelName || '').trim() || DEFAULT_GOOGLE_LABEL,
    autoSyncEnabled: raw.autoSyncEnabled !== false,
    pollIntervalSec: Math.max(30, Math.min(900, Number(raw.pollIntervalSec) || DEFAULT_POLL_INTERVAL_SEC)),
    autoPushOnCheckout: raw.autoPushOnCheckout !== false,
  };
}

export async function saveGoogleContactsConfig(
  patch: Partial<GoogleContactsConfig>,
): Promise<GoogleContactsConfig> {
  const current = await getGoogleContactsConfig();
  const next: GoogleContactsConfig = {
    ...current,
    ...patch,
    clientId:
      patch.clientId !== undefined
        ? sanitizeGoogleClientId(patch.clientId)
        : current.clientId,
    syncScope: (patch.syncScope ?? current.syncScope) === 'label' ? 'label' : 'all',
    labelName:
      patch.labelName !== undefined
        ? String(patch.labelName || '').trim() || DEFAULT_GOOGLE_LABEL
        : current.labelName,
    pollIntervalSec: Math.max(
      30,
      Math.min(900, Number(patch.pollIntervalSec ?? current.pollIntervalSec) || DEFAULT_POLL_INTERVAL_SEC),
    ),
  };
  if (typeof db.settings?.put === 'function') {
    await db.settings.put({ key: GOOGLE_CONTACTS_CONFIG_KEY, value: next });
  }
  return next;
}

export async function getGoogleSyncState(): Promise<GoogleContactsLocalState> {
  if (typeof db.settings?.get !== 'function') return {};
  const row = await db.settings.get(GOOGLE_CONTACTS_STATE_KEY);
  if (!row?.value || typeof row.value !== 'object') return {};
  return row.value as GoogleContactsLocalState;
}

export async function saveGoogleSyncState(state: GoogleContactsLocalState): Promise<void> {
  if (typeof db.settings?.put !== 'function') return;
  await db.settings.put({ key: GOOGLE_CONTACTS_STATE_KEY, value: state });
}

export async function clearGoogleSyncState(): Promise<void> {
  if (typeof db.settings?.delete === 'function') {
    await db.settings.delete(GOOGLE_CONTACTS_STATE_KEY);
  }
}

// --- GIS Script & Interactive OAuth ---

export function loadGoogleIdentityScript(): Promise<void> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('Google Sign-In is only available in the browser.'));
  }
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (gsiLoadPromise) return gsiLoadPromise;

  gsiLoadPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${GOOGLE_GSI_SCRIPT_URL}"]`,
    );
    if (existing) {
      if (window.google?.accounts?.oauth2) {
        resolve();
        return;
      }
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener(
        'error',
        () => {
          gsiLoadPromise = null;
          reject(new Error('Could not load Google Identity script. Check your internet connection.'));
        },
        { once: true },
      );
      return;
    }

    const script = document.createElement('script');
    script.src = GOOGLE_GSI_SCRIPT_URL;
    script.async = true;
    script.defer = true;
    script.onload = () => {
      if (window.google?.accounts?.oauth2) {
        resolve();
      } else {
        gsiLoadPromise = null;
        reject(new Error('Google Identity script loaded without OAuth client support.'));
      }
    };
    script.onerror = () => {
      gsiLoadPromise = null;
      reject(new Error('Failed to load Google Sign-In script. Check CSP or internet connection.'));
    };
    document.head.appendChild(script);
  });

  return gsiLoadPromise;
}

async function fetchConnectedEmail(accessToken: string, fetchFn: typeof fetch): Promise<string | undefined> {
  try {
    const res = await fetchFn('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return undefined;
    const data = (await res.json()) as { email?: string };
    return typeof data.email === 'string' && data.email.trim() ? data.email.trim() : undefined;
  } catch {
    return undefined;
  }
}

export async function connectGoogleContacts(options?: {
  clientId?: string;
  prompt?: '' | 'consent' | 'select_account' | 'select_account consent';
  loginHint?: string;
  fetchFn?: typeof fetch;
}): Promise<{ email?: string; expiresAt: number }> {
  const config = await getGoogleContactsConfig();
  const clientId = sanitizeGoogleClientId(options?.clientId) || config.clientId;
  if (!clientId) {
    throw new Error('Paste your Google OAuth Client ID first (see the 1-time setup guide below).');
  }

  setSessionState('connecting', { error: undefined });
  try {
    await loadGoogleIdentityScript();
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to load Google Sign-In.';
    setSessionState('error', { error: msg });
    throw err;
  }

  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2) {
    const msg = 'Google Identity OAuth client is unavailable.';
    setSessionState('error', { error: msg });
    throw new Error(msg);
  }

  const hint = options?.loginHint ?? config.connectedEmail;
  const fetchFn = options?.fetchFn ?? fetch;

  const tokenResp = await new Promise<GoogleTokenResponse>((resolve, reject) => {
    let settled = false;
    const client = oauth2.initTokenClient({
      client_id: clientId,
      scope: GOOGLE_CONTACTS_SCOPES,
      ...(hint ? { hint } : {}),
      callback: (resp) => {
        if (settled) return;
        settled = true;
        if (resp.error) {
          reject(new Error(resp.error_description || resp.error));
          return;
        }
        if (!resp.access_token) {
          reject(new Error('Google did not return an access token.'));
          return;
        }
        resolve(resp);
      },
      error_callback: (err) => {
        if (settled) return;
        settled = true;
        if (err.type === 'popup_closed') {
          reject(new Error('Google sign-in popup was closed before completing.'));
        } else if (err.type === 'popup_failed_to_open') {
          reject(new Error('Browser blocked the Google sign-in popup. Please allow popups for this site.'));
        } else {
          reject(new Error(err.message || 'Google sign-in failed.'));
        }
      },
    });

    try {
      client.requestAccessToken({
        prompt: options?.prompt ?? '',
        ...(hint ? { hint } : {}),
      });
    } catch (err) {
      if (!settled) {
        settled = true;
        reject(err instanceof Error ? err : new Error('Failed to open Google sign-in prompt.'));
      }
    }
  }).catch((err) => {
    const msg = err instanceof Error ? err.message : 'Google sign-in failed.';
    setSessionState('error', { error: msg });
    throw err;
  });

  const expiresInSec = Math.max(60, Number(tokenResp.expires_in) || 3600);
  const expiresAt = Date.now() + expiresInSec * 1000;
  const accessToken = tokenResp.access_token!;
  const detectedEmail = (await fetchConnectedEmail(accessToken, fetchFn)) || hint;

  if (typeof tokenResp.scope === 'string' && !hasGrantedContactsScope(tokenResp.scope)) {
    activeTokenSession = null;
    setSessionState('error', {
      email: detectedEmail,
      error: GOOGLE_SCOPE_MISSING_MESSAGE,
    });
    if (detectedEmail || clientId !== config.clientId) {
      await saveGoogleContactsConfig({
        ...(clientId !== config.clientId ? { clientId } : {}),
        ...(detectedEmail ? { connectedEmail: detectedEmail } : {}),
      }).catch(() => {});
    }
    throw new Error(GOOGLE_SCOPE_MISSING_MESSAGE);
  }

  activeTokenSession = {
    accessToken,
    expiresAt,
    email: detectedEmail,
  };
  setSessionState('connected', { email: detectedEmail, error: undefined });

  if (detectedEmail || clientId !== config.clientId) {
    await saveGoogleContactsConfig({
      ...(clientId !== config.clientId ? { clientId } : {}),
      ...(detectedEmail ? { connectedEmail: detectedEmail } : {}),
    }).catch(() => {});
  }

  return { email: detectedEmail, expiresAt };
}

export function disconnectGoogleContacts(revokeGrant = false): void {
  const token = activeTokenSession?.accessToken;
  activeTokenSession = null;
  if (revokeGrant && token && typeof window !== 'undefined') {
    try {
      window.google?.accounts?.oauth2?.revoke?.(token, () => {});
    } catch {
      // ignore revoke cleanup errors
    }
  }
  setSessionState('disconnected', { email: undefined, error: undefined });
}

// --- People API v1 REST Helpers ---

async function googleApiJson<T>(
  url: string,
  token: string,
  init: RequestInit | undefined,
  fetchFn: typeof fetch,
): Promise<{ status: number; data: T }> {
  const res = await fetchFn(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (res.status === 401) {
    markGoogleSessionExpired();
    throw new GoogleAuthExpiredError();
  }

  if (isInsufficientScopeError(res.status, data)) {
    activeTokenSession = null;
    setSessionState('error', { error: GOOGLE_SCOPE_MISSING_MESSAGE });
    throw new Error(GOOGLE_SCOPE_MISSING_MESSAGE);
  }

  return { status: res.status, data: data as T };
}

function googleErrorMessage(status: number, payload: unknown, fallback: string): string {
  const errObj = (payload as { error?: { message?: string } } | null)?.error;
  if (errObj?.message) return `${errObj.message} (HTTP ${status})`;
  return `${fallback} (HTTP ${status})`;
}

/** Extracts normalized contact fields from a Google People API Person resource. */
export function parseGooglePerson(
  person: any,
  requiredGroupResourceName?: string,
): ExternalContactInput | null {
  if (!person || person.metadata?.deleted) return null;

  if (requiredGroupResourceName) {
    const memberships = Array.isArray(person.memberships) ? person.memberships : [];
    const inGroup = memberships.some(
      (m: any) => m?.contactGroupMembership?.contactGroupResourceName === requiredGroupResourceName,
    );
    if (!inGroup) return null;
  }

  const rawPhones: string[] = [];
  for (const entry of Array.isArray(person.phoneNumbers) ? person.phoneNumbers : []) {
    const val = String(entry?.value || entry?.canonicalForm || '').trim();
    if (val) rawPhones.push(val);
    const canon = String(entry?.canonicalForm || '').trim();
    if (canon && canon !== val) rawPhones.push(canon);
  }
  if (rawPhones.length === 0) return null;

  const firstNameObj = Array.isArray(person.names) ? person.names[0] : undefined;
  const fullName =
    String(firstNameObj?.displayName || '').trim() ||
    [firstNameObj?.givenName, firstNameObj?.middleName, firstNameObj?.familyName]
      .filter(Boolean)
      .join(' ')
      .trim() ||
    String(person.organizations?.[0]?.name || '').trim();

  const firstAddr = Array.isArray(person.addresses) ? person.addresses[0] : undefined;
  const address =
    String(firstAddr?.formattedValue || '').trim() ||
    [firstAddr?.streetAddress, firstAddr?.city].filter(Boolean).join(', ').trim();

  let latestUpdateTime: string | undefined;
  let latestMs = 0;
  for (const src of Array.isArray(person.metadata?.sources) ? person.metadata.sources : []) {
    if (typeof src?.updateTime === 'string') {
      const ms = Date.parse(src.updateTime);
      if (!Number.isNaN(ms) && ms > latestMs) {
        latestMs = ms;
        latestUpdateTime = new Date(ms).toISOString();
      }
    }
  }

  return {
    name: fullName,
    phones: rawPhones,
    ...(address ? { address } : {}),
    ...(typeof person.resourceName === 'string' ? { googleResourceName: person.resourceName } : {}),
    ...(typeof person.etag === 'string' ? { googleEtag: person.etag } : {}),
    ...(latestUpdateTime ? { updatedAt: latestUpdateTime } : {}),
  };
}

export async function ensureGoogleContactGroup(
  token: string,
  labelName: string,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  const cleanLabel = labelName.trim() || DEFAULT_GOOGLE_LABEL;
  let pageToken = '';

  for (let page = 0; page < 10; page++) {
    const qs = new URLSearchParams({ pageSize: '200' });
    if (pageToken) qs.set('pageToken', pageToken);
    const { status, data } = await googleApiJson<{
      contactGroups?: Array<{ resourceName?: string; name?: string; formattedName?: string; groupType?: string }>;
      nextPageToken?: string;
    }>(`${GOOGLE_PEOPLE_BASE_URL}/contactGroups?${qs.toString()}`, token, { method: 'GET' }, fetchFn);

    if (status < 200 || status >= 300) {
      throw new Error(googleErrorMessage(status, data, 'Failed to read Google Contact groups'));
    }

    const match = (data?.contactGroups ?? []).find(
      (g) =>
        g.groupType === 'USER_CONTACT_GROUP' &&
        (g.name || g.formattedName || '').trim().toLowerCase() === cleanLabel.toLowerCase(),
    );
    if (match?.resourceName) return match.resourceName;

    if (!data?.nextPageToken) break;
    pageToken = data.nextPageToken;
  }

  const created = await googleApiJson<{ resourceName?: string }>(
    `${GOOGLE_PEOPLE_BASE_URL}/contactGroups`,
    token,
    {
      method: 'POST',
      body: JSON.stringify({ contactGroup: { name: cleanLabel } }),
    },
    fetchFn,
  );

  if (created.status < 200 || created.status >= 300 || !created.data?.resourceName) {
    throw new Error(googleErrorMessage(created.status, created.data, 'Failed to create Google Contact group'));
  }

  return created.data.resourceName;
}

function buildCreateContactBody(customer: Customer, groupResourceName?: string): Record<string, unknown> {
  const formattedPhone = toGooglePhoneFormat(customer.phone || customer.id);
  const displayName = (customer.name || '').trim() || customer.phone || formattedPhone;
  const body: Record<string, unknown> = {
    names: [{ givenName: displayName }],
    phoneNumbers: [{ value: formattedPhone, type: 'mobile' }],
  };
  if (customer.address?.trim()) {
    body.addresses = [{ formattedValue: customer.address.trim(), type: 'home' }];
  }
  if (groupResourceName) {
    body.memberships = [
      { contactGroupMembership: { contactGroupResourceName: groupResourceName } },
    ];
  }
  return body;
}

async function createGoogleContactFromCustomer(
  token: string,
  customer: Customer,
  groupResourceName: string | undefined,
  fetchFn: typeof fetch,
): Promise<{ resourceName?: string; etag?: string }> {
  const { status, data } = await googleApiJson<{ resourceName?: string; etag?: string }>(
    `${GOOGLE_PEOPLE_BASE_URL}/people:createContact?personFields=names,phoneNumbers,addresses,memberships,metadata`,
    token,
    {
      method: 'POST',
      body: JSON.stringify(buildCreateContactBody(customer, groupResourceName)),
    },
    fetchFn,
  );
  if (status < 200 || status >= 300) {
    throw new Error(googleErrorMessage(status, data, 'Failed to save contact in Google Contacts'));
  }
  return {
    resourceName: data?.resourceName,
    etag: data?.etag,
  };
}

interface PullConnectionsOutcome {
  contacts: ExternalContactInput[];
  seenCanonicalPhones: Set<string>;
  nextSyncToken?: string;
  usedFullSync: boolean;
}

async function pullConnectionsFromGoogle(
  token: string,
  syncToken: string | undefined,
  requiredGroupResourceName: string | undefined,
  fetchFn: typeof fetch,
): Promise<PullConnectionsOutcome> {
  let activeSyncToken = syncToken;
  let usedFullSync = !activeSyncToken;

  for (let attempt = 0; attempt < 2; attempt++) {
    const parsedContacts: ExternalContactInput[] = [];
    const seenCanonicalPhones = new Set<string>();
    let pageToken = '';
    let nextSyncToken: string | undefined;
    let expiredSyncToken = false;

    for (let page = 0; page < 50; page++) {
      const qs = new URLSearchParams({
        personFields: 'names,phoneNumbers,addresses,memberships,metadata',
        pageSize: '200',
        requestSyncToken: 'true',
      });
      if (activeSyncToken) qs.set('syncToken', activeSyncToken);
      if (pageToken) qs.set('pageToken', pageToken);

      const { status, data } = await googleApiJson<{
        connections?: any[];
        nextPageToken?: string;
        nextSyncToken?: string;
      }>(`${GOOGLE_PEOPLE_BASE_URL}/people/me/connections?${qs.toString()}`, token, { method: 'GET' }, fetchFn);

      if (status === 410 || (status === 400 && activeSyncToken)) {
        expiredSyncToken = true;
        break;
      }
      if (status < 200 || status >= 300) {
        throw new Error(googleErrorMessage(status, data, 'Failed to read Google Contacts'));
      }

      for (const person of data?.connections ?? []) {
        const parsed = parseGooglePerson(person, requiredGroupResourceName);
        if (!parsed) continue;
        parsedContacts.push(parsed);
        for (const p of parsed.phones) {
          const canon = canonicalPhoneDigits(formatPosCustomerPhone(p) || p);
          if (canon.length >= 5) seenCanonicalPhones.add(canon);
        }
      }

      if (data?.nextSyncToken) nextSyncToken = data.nextSyncToken;
      if (!data?.nextPageToken) break;
      pageToken = data.nextPageToken;
    }

    if (expiredSyncToken) {
      activeSyncToken = undefined;
      usedFullSync = true;
      continue;
    }

    return {
      contacts: parsedContacts,
      seenCanonicalPhones,
      nextSyncToken,
      usedFullSync,
    };
  }

  return { contacts: [], seenCanonicalPhones: new Set(), usedFullSync: true };
}

function summarizeSyncResult(result: GoogleSyncPassResult): string {
  const parts: string[] = [];
  if (result.pulledAdded > 0) parts.push(`+${result.pulledAdded} from phone`);
  if (result.pulledUpdated > 0) parts.push(`${result.pulledUpdated} updated from phone`);
  if (result.pushedCreated > 0) parts.push(`+${result.pushedCreated} saved to phone`);
  if (result.pushedUpdated > 0) parts.push(`${result.pushedUpdated} updated on phone`);
  if (result.remainingToPush > 0) parts.push(`${result.remainingToPush} queued for next pass`);
  return parts.length > 0 ? parts.join(' · ') : 'Up to date';
}

/**
 * Executes a full or incremental 2-way sync between Google Contacts and POS `db.customers`.
 * Non-destructive: never deletes local customers or lowers orders/spend/loyalty.
 */
export async function runGoogleContactsSync(options?: {
  forceFull?: boolean;
  fetchFn?: typeof fetch;
}): Promise<GoogleSyncPassResult> {
  const token = getActiveGoogleToken();
  if (!token) {
    throw new GoogleAuthExpiredError();
  }

  const fetchFn = options?.fetchFn ?? fetch;
  const prevStatus = sessionStatus;
  setSessionState('syncing', { error: undefined });

  try {
    const config = await getGoogleContactsConfig();
    const state = await getGoogleSyncState();
    const scopeKey = `${sessionEmail || config.connectedEmail || ''}|${config.syncScope}|${config.labelName}`;
    const forceFull = Boolean(options?.forceFull || state.scopeKey !== scopeKey);

    const groupResourceName =
      state.groupResourceName && state.scopeKey === scopeKey
        ? state.groupResourceName
        : await ensureGoogleContactGroup(token, config.labelName, fetchFn);

    const requiredGroup = config.syncScope === 'label' ? groupResourceName : undefined;
    const pull = await pullConnectionsFromGoogle(
      token,
      forceFull ? undefined : state.syncToken,
      requiredGroup,
      fetchFn,
    );

    const importRes = await importPhoneContactsToDb(pull.contacts, 'GOOGLE');

    // Step B: push local POS customers without a Google resource link (capped per pass)
    const allCustomers = typeof db.customers?.toArray === 'function' ? await db.customers.toArray() : [];
    const unlinked = allCustomers.filter((c) => {
      if (c.googleResourceName) return false;
      const phone = formatPosCustomerPhone(c.phone || c.id);
      if (!phone) return false;
      const canon = canonicalPhoneDigits(phone);
      if (pull.usedFullSync && canon && pull.seenCanonicalPhones.has(canon)) return false;
      return true;
    });

    const batch = unlinked.slice(0, MAX_PUSH_PER_SYNC_PASS);
    const remainingToPush = Math.max(0, unlinked.length - batch.length);
    let pushedCreated = 0;

    for (const cust of batch) {
      const created = await createGoogleContactFromCustomer(token, cust, groupResourceName, fetchFn);
      if (created.resourceName) {
        await db.customers.put({
          ...cust,
          googleResourceName: created.resourceName,
          ...(created.etag ? { googleEtag: created.etag } : {}),
          source: cust.source || 'POS',
          updatedAt: new Date().toISOString(),
        });
        pushedCreated++;
      }
    }

    await saveGoogleSyncState({
      syncToken: pull.nextSyncToken ?? (forceFull ? undefined : state.syncToken),
      groupResourceName,
      scopeKey,
    });

    const syncedAt = new Date().toISOString();
    const result: GoogleSyncPassResult = {
      pulledAdded: importRes.added,
      pulledUpdated: importRes.updated,
      pushedCreated,
      pushedUpdated: 0,
      remainingToPush,
      skipped: importRes.skipped,
      fullResync: pull.usedFullSync,
      syncedAt,
    };

    await saveGoogleContactsConfig({
      lastSyncedAt: syncedAt,
      lastSyncSummary: summarizeSyncResult(result),
    });

    setSessionState('connected', { error: undefined });
    return result;
  } catch (err) {
    if (err instanceof GoogleAuthExpiredError) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : 'Google Contacts sync failed.';
    setSessionState(prevStatus === 'disconnected' ? 'disconnected' : 'error', { error: msg });
    throw err;
  }
}

/**
 * Pushes a single POS customer (e.g. right after checkout or CRM name edit) to Google Contacts
 * when a session is active. Preserves any extra phone numbers/notes already saved on the phone.
 */
export async function syncSingleCustomerToGoogle(
  phone: string | undefined,
  fetchFn: typeof fetch = fetch,
): Promise<'created' | 'updated' | 'skipped'> {
  const token = getActiveGoogleToken();
  if (!token) return 'skipped';

  const config = await getGoogleContactsConfig();
  if (!config.autoPushOnCheckout) return 'skipped';

  const customer = await findCustomerByCanonicalPhone(phone);
  if (!customer || !formatPosCustomerPhone(customer.phone || customer.id)) {
    return 'skipped';
  }

  const state = await getGoogleSyncState();
  const groupResourceName =
    state.groupResourceName || (await ensureGoogleContactGroup(token, config.labelName, fetchFn));
  if (!state.groupResourceName) {
    await saveGoogleSyncState({ ...state, groupResourceName });
  }

  if (customer.googleResourceName) {
    const existingRemote = await googleApiJson<any>(
      `${GOOGLE_PEOPLE_BASE_URL}/${customer.googleResourceName}?personFields=names,phoneNumbers,addresses,memberships,metadata`,
      token,
      { method: 'GET' },
      fetchFn,
    );

    if (existingRemote.status === 200 && existingRemote.data && !existingRemote.data.metadata?.deleted) {
      const remotePerson = existingRemote.data;
      const remoteName = String(remotePerson.names?.[0]?.displayName || '').trim();
      const localName = (customer.name || '').trim();
      const remoteAddr = String(remotePerson.addresses?.[0]?.formattedValue || '').trim();
      const localAddr = (customer.address || '').trim();

      const updateFields: string[] = [];
      const patchBody: Record<string, unknown> = {
        etag: remotePerson.etag || customer.googleEtag,
      };

      if (localName && localName !== remoteName) {
        updateFields.push('names');
        patchBody.names = [{ givenName: localName }];
      }
      if (localAddr && localAddr !== remoteAddr) {
        updateFields.push('addresses');
        patchBody.addresses = [{ formattedValue: localAddr, type: 'home' }];
      }

      if (updateFields.length === 0) {
        if (remotePerson.etag && remotePerson.etag !== customer.googleEtag) {
          await db.customers.put({ ...customer, googleEtag: remotePerson.etag });
        }
        return 'skipped';
      }

      const patchQs = new URLSearchParams({
        updatePersonFields: updateFields.join(','),
        personFields: 'names,phoneNumbers,addresses,memberships,metadata',
      });
      const updated = await googleApiJson<{ resourceName?: string; etag?: string }>(
        `${GOOGLE_PEOPLE_BASE_URL}/${customer.googleResourceName}:updateContact?${patchQs.toString()}`,
        token,
        {
          method: 'PATCH',
          body: JSON.stringify(patchBody),
        },
        fetchFn,
      );

      if (updated.status >= 200 && updated.status < 300) {
        await db.customers.put({
          ...customer,
          googleResourceName: updated.data?.resourceName || customer.googleResourceName,
          googleEtag: updated.data?.etag || customer.googleEtag,
          updatedAt: new Date().toISOString(),
        });
        return 'updated';
      }
    }
    // Fall through to create if remote returned 404 or was deleted
  }

  const created = await createGoogleContactFromCustomer(token, customer, groupResourceName, fetchFn);
  if (created.resourceName) {
    await db.customers.put({
      ...customer,
      googleResourceName: created.resourceName,
      ...(created.etag ? { googleEtag: created.etag } : {}),
      source: customer.source || 'POS',
      updatedAt: new Date().toISOString(),
    });
    return 'created';
  }
  return 'skipped';
}
