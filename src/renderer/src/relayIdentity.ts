import {
  CLOUD_RELAY_CLIENT, CLOUD_RELAY_INSTALL_TOKEN_HEADER, cloudRelayBase,
  isGoogleVideoUrl,
} from './cloudRelay';

// Identità per installazione del relay cloud (Fase 2.5): ogni browser/PWA
// che usa il relay senza PC ha una chiave ECDSA P-256 propria, generata sul
// dispositivo e registrata al Worker con un invito monouso. Nessun segreto
// condiviso nel client pubblico; il device token del pairing PC non viene
// mai mandato al relay (è una credenziale LAN).
//
// Storage per piattaforma:
// - browser/PWA (iPhone Safari incluso): chiave privata NON esportabile in
//   IndexedDB dove il browser consente di clonare CryptoKey; refresh token
//   (inutile senza prova di possesso) nello stesso record; access token
//   solo in memoria + cookie HttpOnly same-origin Path=/media emesso dal
//   Worker. Se IndexedDB non accetta la chiave, identità solo di sessione:
//   al riavvio serve un nuovo invito, ma locale/offline non si bloccano.
// - Safari e PWA Home hanno storage separati: sono due installazioni, la
//   seconda può richiedere un secondo invito (come il pairing, va fatto
//   prima nella PWA definitiva). Se Safari/PWA perde lo storage: nuovo
//   invito, i brani locali restano.
// - desktop Electron e Android nativo normalmente NON usano il relay
//   (diretta dall'IP del dispositivo): nessuna identità creata lì; se un
//   domani servisse, desktop dovrà usare safeStorage via IPC (invariante
//   repo), non localStorage.
// - relay attualmente online senza /install/* (pre-deploy): 404/405/501 =>
//   cache negativa 24h e si prosegue anonimi in dual-mode, senza rompere
//   riproduzione/API. Enforcement acceso senza identità: il Worker risponde
//   401 e la UI deve chiedere un invito (evento mh-relay-identity).

export type RelayIdentityStatus =
  | 'unknown' | 'ready' | 'invite-required' | 'unavailable' | 'revoked';

interface StoredIdentity {
  installId: string;
  generation: number;
  privateKey: CryptoKey;
  publicJwk: { kty: 'EC'; crv: 'P-256'; x: string; y: string };
  refreshToken: string;
  refreshExpiresAt: number; // ms
  createdAt: number;
}

const DB_NAME = 'oplay-relay-identity';
const INVITE_SESSION_KEY = 'mh-relay-invite';
const UNSUPPORTED_KEY = 'mh-relay-install-unsupported-until';

let identity: StoredIdentity | null = null;
let identityLoaded = false;
let accessCache: { token: string; expiresAt: number } | null = null;
let status: RelayIdentityStatus = 'unknown';
let inflight: Promise<string> | null = null;
const ticketCache = new Map<string, { ticket: string; expiresAt: number }>();

function setStatus(next: RelayIdentityStatus): void {
  if (status === next) return;
  status = next;
  try {
    window.dispatchEvent(new CustomEvent('mh-relay-identity', { detail: next }));
  } catch { /* ambiente non-browser */ }
}

export function relayIdentityStatus(): RelayIdentityStatus {
  return status;
}

// --- IndexedDB minimo ------------------------------------------------------
function idb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => { req.result.createObjectStore('identity'); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}

async function idbGet(): Promise<StoredIdentity | null> {
  const db = await idb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const req = db.transaction('identity').objectStore('identity').get('current');
      req.onsuccess = () => resolve((req.result as StoredIdentity) || null);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}

async function idbPut(value: StoredIdentity | null): Promise<boolean> {
  const db = await idb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const store = db.transaction('identity', 'readwrite').objectStore('identity');
      const req = value ? store.put(value, 'current') : store.delete('current');
      req.onsuccess = () => resolve(true);
      req.onerror = () => resolve(false);
    } catch { resolve(false); }
  });
}

// --- Codifica/firma (formato identico a cloud/relay/src/installAuth.ts) ---
function b64u(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function signPossession(
  key: CryptoKey, purpose: string, challenge: string, extra: string,
): Promise<string> {
  const message = ['oplay-relay/v1', purpose, challenge, extra].join('\n');
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(message),
  );
  return b64u(new Uint8Array(sig));
}

async function thumbprint(jwk: StoredIdentity['publicJwk']): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(`oplay-relay-key/v1.${jwk.x}.${jwk.y}`),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
}

// --- Chiamate /install/* ---------------------------------------------------
class InstallError extends Error {
  constructor(public code: string, public httpStatus: number) {
    super(code);
  }
}

function installUnsupported(): boolean {
  try {
    return Number(localStorage.getItem(UNSUPPORTED_KEY) || 0) > Date.now();
  } catch { return false; }
}

async function postInstall(
  path: string, body: Record<string, unknown>, accessToken = '',
): Promise<Record<string, unknown>> {
  const base = cloudRelayBase();
  if (!base) throw new InstallError('relay_unconfigured', 0);
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-oplay-client': CLOUD_RELAY_CLIENT,
  };
  if (accessToken) headers[CLOUD_RELAY_INSTALL_TOKEN_HEADER] = accessToken;
  const res = await fetch(`${base}${path}`, {
    method: 'POST', headers, body: JSON.stringify(body),
    credentials: 'same-origin',
  });
  if (res.status === 404 || res.status === 405 || res.status === 501) {
    // Relay online pre-token: non insistere a ogni richiesta.
    try {
      localStorage.setItem(UNSUPPORTED_KEY, String(Date.now() + 24 * 3600 * 1000));
    } catch { /* */ }
    throw new InstallError('install_unsupported', res.status);
  }
  const data = await res.json().catch(() => ({})) as Record<string, unknown>;
  if (!res.ok) {
    throw new InstallError(
      typeof data.error === 'string' ? data.error : 'install_failed', res.status,
    );
  }
  return data;
}

async function challenge(purpose: string, installId = ''): Promise<string> {
  const out = await postInstall('/install/challenge', { purpose, installId });
  if (typeof out.challenge !== 'string') throw new InstallError('bad_challenge', 0);
  return out.challenge;
}

function acceptTokens(
  out: Record<string, unknown>, base: Omit<StoredIdentity, 'refreshToken' | 'refreshExpiresAt'>,
): string {
  const accessToken = typeof out.accessToken === 'string' ? out.accessToken : '';
  const refreshToken = typeof out.refreshToken === 'string' ? out.refreshToken : '';
  if (!accessToken || !refreshToken) throw new InstallError('bad_tokens', 0);
  identity = {
    ...base,
    installId: typeof out.installId === 'string' ? out.installId : base.installId,
    generation: typeof out.generation === 'number' ? out.generation : base.generation,
    refreshToken,
    refreshExpiresAt: Date.now()
      + (typeof out.refreshExpiresIn === 'number' ? out.refreshExpiresIn : 0) * 1000,
  };
  accessCache = {
    token: accessToken,
    expiresAt: Date.now()
      + (typeof out.expiresIn === 'number' ? out.expiresIn : 3600) * 1000,
  };
  void idbPut(identity); // se fallisce: identità di sessione, vedi header
  setStatus('ready');
  return accessToken;
}

async function register(inviteCode: string): Promise<string> {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'],
  );
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const publicJwk = {
    kty: 'EC' as const, crv: 'P-256' as const,
    x: String(jwk.x), y: String(jwk.y),
  };
  const ch = await challenge('register');
  const signature = await signPossession(
    pair.privateKey, 'register', ch, await thumbprint(publicJwk),
  );
  const out = await postInstall('/install/register', {
    publicKey: publicJwk, challenge: ch, signature, inviteCode,
    label: 'browser',
  });
  try { sessionStorage.removeItem(INVITE_SESSION_KEY); } catch { /* */ }
  return acceptTokens(out, {
    installId: '', generation: 1, privateKey: pair.privateKey,
    publicJwk, createdAt: Date.now(),
  });
}

async function refresh(): Promise<string> {
  if (!identity) throw new InstallError('no_identity', 0);
  const ch = await challenge('refresh', identity.installId);
  const signature = await signPossession(
    identity.privateKey, 'refresh', ch, identity.installId,
  );
  const out = await postInstall('/install/token', {
    installId: identity.installId, challenge: ch, signature,
    refreshToken: identity.refreshToken,
  });
  const { refreshToken: _old, refreshExpiresAt: _exp, ...base } = identity;
  return acceptTokens(out, base);
}

async function loadIdentity(): Promise<void> {
  if (identityLoaded) return;
  identityLoaded = true;
  identity = await idbGet();
  if (identity && identity.refreshExpiresAt <= Date.now()) {
    // Famiglia refresh scaduta (30 giorni): serve un nuovo invito per una
    // nuova famiglia; la chiave resta e la registrazione è idempotente.
    setStatus('invite-required');
  } else if (identity) {
    setStatus('ready');
  }
}

export function pendingInviteCode(): string {
  try { return sessionStorage.getItem(INVITE_SESSION_KEY) || ''; } catch { return ''; }
}

// Link invito: codice nel frammento (#invite=…), mai inviato al server.
// Lo catturiamo, lo togliamo dalla barra indirizzi e lo teniamo solo per
// la sessione del tab finché la registrazione non riesce.
export function captureInviteFromUrl(): string {
  try {
    const match = /[#&]invite=([A-Za-z0-9_-]{8,128})/.exec(location.hash);
    if (match) {
      sessionStorage.setItem(INVITE_SESSION_KEY, match[1]);
      history.replaceState(null, '', location.pathname + location.search);
      return match[1];
    }
  } catch { /* */ }
  return pendingInviteCode();
}

export function setInviteCode(code: string): void {
  try {
    if (code.trim()) sessionStorage.setItem(INVITE_SESSION_KEY, code.trim());
    else sessionStorage.removeItem(INVITE_SESSION_KEY);
  } catch { /* */ }
}

// Access token valido o '' se non provisionato/non supportato: mai blocca
// locale/offline, in dual-mode il relay accetta comunque anonimi.
export function ensureRelayAccessToken(force = false): Promise<string> {
  if (!force && accessCache && accessCache.expiresAt - Date.now() > 60_000) {
    return Promise.resolve(accessCache.token);
  }
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      if (installUnsupported()) { setStatus('unavailable'); return ''; }
      await loadIdentity();
      if (identity && identity.refreshExpiresAt > Date.now()) {
        try {
          return await refresh();
        } catch (e) {
          if (e instanceof InstallError
            && (e.code === 'install_revoked' || e.code === 'refresh_reuse_detected')) {
            identity = null;
            accessCache = null;
            await idbPut(null);
            setStatus('revoked');
            return '';
          }
          if (e instanceof InstallError && e.code === 'install_unsupported') {
            setStatus('unavailable');
            return '';
          }
          // Rete/5xx: se l'access in cache è ancora valido usalo, altrimenti
          // dual-mode anonimo; si riprova alla prossima richiesta.
          if (accessCache && accessCache.expiresAt > Date.now()) return accessCache.token;
          return '';
        }
      }
      const invite = captureInviteFromUrl();
      if (!invite) { setStatus('invite-required'); return ''; }
      try {
        // Chiave esistente con famiglia scaduta: stessa chiave, nuovo
        // invito, nuova famiglia (registrazione idempotente lato Worker).
        if (identity) {
          const ch = await challenge('register');
          const signature = await signPossession(
            identity.privateKey, 'register', ch, await thumbprint(identity.publicJwk),
          );
          const out = await postInstall('/install/register', {
            publicKey: identity.publicJwk, challenge: ch, signature,
            inviteCode: invite, label: 'browser',
          });
          try { sessionStorage.removeItem(INVITE_SESSION_KEY); } catch { /* */ }
          const { refreshToken: _o, refreshExpiresAt: _e, ...base } = identity;
          return acceptTokens(out, base);
        }
        return await register(invite);
      } catch (e) {
        if (e instanceof InstallError && e.code === 'install_unsupported') {
          setStatus('unavailable');
        } else if (e instanceof InstallError
          && (e.code === 'invite_invalid' || e.code === 'invite_required')) {
          setStatus('invite-required');
        }
        return '';
      }
    } catch {
      return '';
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

// Rotazione chiave: vecchia firma la nuova, nuova prova di esistere.
export async function rotateRelayIdentity(): Promise<boolean> {
  await loadIdentity();
  if (!identity) return false;
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'],
  );
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const publicJwk = {
    kty: 'EC' as const, crv: 'P-256' as const,
    x: String(jwk.x), y: String(jwk.y),
  };
  const ch = await challenge('rotate', identity.installId);
  const signature = await signPossession(
    identity.privateKey, 'rotate', ch, await thumbprint(publicJwk),
  );
  const newSignature = await signPossession(
    pair.privateKey, 'rotate-new', ch, identity.installId,
  );
  const out = await postInstall('/install/rotate', {
    installId: identity.installId, newPublicKey: publicJwk,
    challenge: ch, signature, newSignature,
  });
  acceptTokens(out, {
    installId: identity.installId, generation: identity.generation + 1,
    privateKey: pair.privateKey, publicJwk, createdAt: identity.createdAt,
  });
  return true;
}

// Auto-revoca firmata: dopo, questa installazione non rinnova più.
export async function revokeRelayIdentity(): Promise<boolean> {
  await loadIdentity();
  if (!identity) return false;
  const ch = await challenge('revoke', identity.installId);
  const signature = await signPossession(
    identity.privateKey, 'revoke', ch, identity.installId,
  );
  await postInstall('/install/revoke', {
    installId: identity.installId, challenge: ch, signature,
  });
  identity = null;
  accessCache = null;
  ticketCache.clear();
  await idbPut(null);
  setStatus('invite-required');
  return true;
}

// URL media per <audio>: same-origin basta il cookie HttpOnly emesso a
// register/refresh (rinnovato in silenzio, copre audio lungo e range);
// cross-origin serve un ticket firmato 10 minuti legato a installazione e
// URL esatto — mai l'access token lungo in query.
export async function relayMediaUrl(target: string): Promise<string> {
  const base = cloudRelayBase();
  if (!base || !isGoogleVideoUrl(target) || target.startsWith(`${base}/`)) {
    return target;
  }
  const plain = `${base}/media?url=${encodeURIComponent(target)}`
    + `&client=${encodeURIComponent(CLOUD_RELAY_CLIENT)}`;
  const access = await ensureRelayAccessToken();
  if (!access) return plain; // dual-mode / non provisionato
  try {
    if (new URL(base).origin === location.origin) return plain; // cookie
  } catch { return plain; }
  const cached = ticketCache.get(target);
  if (cached && cached.expiresAt - Date.now() > 60_000) {
    return `${plain}&media_ticket=${encodeURIComponent(cached.ticket)}`;
  }
  try {
    const out = await postInstall('/install/media-ticket', { target }, access);
    if (typeof out.ticket !== 'string') return plain;
    ticketCache.set(target, {
      ticket: out.ticket,
      expiresAt: Date.now()
        + (typeof out.expiresIn === 'number' ? out.expiresIn : 600) * 1000,
    });
    return `${plain}&media_ticket=${encodeURIComponent(out.ticket)}`;
  } catch {
    return plain;
  }
}
