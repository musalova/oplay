// Identità per installazione del relay (Fase 2.5, decisione Ivano: token
// per installazione VERO, niente segreto statico condiviso).
//
// Modello:
// - ogni installazione genera una coppia ECDSA P-256; la privata resta sul
//   dispositivo (IndexedDB, non esportabile dove il browser lo consente),
//   al Worker arriva solo la pubblica;
// - il registro (D1 in produzione, Durable Object come ripiego/test, vedi
//   worker.ts) conserva pubblica, stato (attiva/revocata), generazione,
//   famiglia refresh e codici invito monouso hashati. Riscatto invito e
//   anti-replay sono atomici nel registro (UPDATE condizionale in D1);
// - l'accesso quotidiano è un token firmato HMAC dal Worker (chiave solo
//   lato server, wrangler secret), 24 ore, legato a installazione e
//   generazione, con controllo revoca in cache in-isolate (60s, fail-closed
//   se il registro è giù e la cache supera 5 minuti). Rinnovo entro 30
//   giorni solo con refresh rotante + prova di possesso (firma su challenge
//   monouso anti-replay); riuso di un refresh già ruotato revoca la
//   famiglia. Rubare la chiave di un'installazione non compromette le altre;
// - il canale media usa lo stesso access token via cookie HttpOnly
//   same-origin, oppure un ticket breve legato alla singola risorsa
//   (worker.ts): mai la credenziale lunga in query.
//
// Questo modulo è puro rispetto a Cloudflare: registro e storage sono
// interfacce, così i test girano in vitest senza workerd.

export type InstallStatus = 'active' | 'revoked';
export type EnrollmentMode = 'open' | 'invite' | 'closed';
// Finestra di ripresa riscatto invito per la stessa installazione dopo un
// fallimento di scrittura: abbastanza per un retry umano/automatico,
// abbastanza breve da non tenere vivo un invito consumato.
export const INVITE_RESUME_WINDOW_MS = 24 * 3600 * 1000;
// Grace sul refresh precedente: copre la risposta persa in rete (retry
// immediato con prova di possesso), non un riuso tardivo da furto.
export const REFRESH_GRACE_MS = 120 * 1000;

export interface InstallRecord {
  id: string;
  publicJwk: { kty: 'EC'; crv: 'P-256'; x: string; y: string };
  thumbprint: string;
  generation: number;
  status: InstallStatus;
  enrollment: 'open' | 'invite';
  label: string;
  createdAt: number;
  lastSeenAt: number;
  revokedAt?: number;
  // Famiglia refresh (max 30 giorni): jti corrente hashato, rotazione a
  // ogni rinnovo; riuso di un refresh già ruotato = revoca intera famiglia.
  refreshFamilyId?: string;
  refreshJtiHash?: string;
  refreshFamilyCreatedAt?: number;
  refreshCounter?: number;
  // Idempotenza su risposta persa (review Sasha): il jti corrente in chiaro
  // non è una credenziale da solo (il token richiede la firma HMAC lato
  // server + prova di possesso), ma permette di riemettere lo STESSO
  // refresh token quando il client ritenta con quello precedente entro la
  // finestra di grace, invece di ruotare di nuovo o revocare la famiglia.
  refreshJti?: string;
  refreshIssuedAt?: number; // secondi, iat del refresh corrente
  previousRefreshJtiHash?: string;
  previousRefreshGraceUntil?: number; // ms epoch, finestra breve post-rotazione
}

export interface AuditEvent {
  at: number;
  type: 'register' | 'refresh' | 'rotate' | 'revoke' | 'invite_created'
    | 'invite_redeemed' | 'refresh_reuse' | 'admin_revoke' | 'admin_passkey'
    | 'admin_emergency';
  installId?: string;
  outcome: 'ok' | 'denied';
}

export interface InviteRecord {
  codeHash: string;
  expiresAt: number;
  usedAt?: number;
  usedBy?: string;
}

// Credenziale passkey dell'operatore (pagina admin standalone): solo chiave
// pubblica e contatore firme. Registrazione reale = passo di deploy con la
// passkey di Ivano; qui nessun segreto e nessuna protezione simulata.
export interface AdminCredential {
  credentialId: string; // base64url
  publicJwk: InstallRecord['publicJwk'];
  signCount: number;
  createdAt: number;
}

export interface InstallRegistry {
  getInstall(id: string): Promise<InstallRecord | null>;
  getInstallByThumbprint(thumbprint: string): Promise<InstallRecord | null>;
  putInstall(record: InstallRecord): Promise<void>;
  deleteInstall(id: string, thumbprint: string): Promise<void>;
  deleteThumbprint(thumbprint: string): Promise<void>;
  createInvite(record: InviteRecord): Promise<void>;
  // Riscatta un invito in modo atomico dal punto di vista del registro:
  // true per il primo riscatto entro la scadenza, e per la RIPRESA da
  // parte della stessa installazione (stessa chiave, id deterministico)
  // entro INVITE_RESUME_WINDOW_MS se la scrittura dell'installazione è
  // fallita dopo il riscatto: l'invito non si brucia per un errore di
  // storage, ma nessun'altra installazione può riusarlo.
  consumeInvite(codeHash: string, installId: string, now: number): Promise<boolean>;
  // Anti-replay delle challenge: true solo la prima volta per quel jti.
  consumeNonce(jti: string, expiresAt: number, now: number): Promise<boolean>;
  countInstalls(): Promise<number>;
  audit(event: AuditEvent): Promise<void>;
  listAudit(limit: number): Promise<AuditEvent[]>;
  getAdminCredential(): Promise<AdminCredential | null>;
  putAdminCredential(cred: AdminCredential): Promise<void>;
}

// Storage minimo del Durable Object (ctx.storage): get/put/delete/list.
export interface RegistryStorage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
  list<T>(options: { prefix: string }): Promise<Map<string, T>>;
}

// Registro su storage del Durable Object. Un solo DO globale: le operazioni
// sono solo provisioning/rinnovo/rotazione/revoca (rare), la verifica degli
// access token è stateless e non passa di qui — niente collo di bottiglia
// sul percorso media/API.
export class StorageInstallRegistry implements InstallRegistry {
  constructor(private readonly storage: RegistryStorage) {}

  async getInstall(id: string): Promise<InstallRecord | null> {
    return (await this.storage.get<InstallRecord>(`install:${id}`)) ?? null;
  }

  async getInstallByThumbprint(thumbprint: string): Promise<InstallRecord | null> {
    const id = await this.storage.get<string>(`thumb:${thumbprint}`);
    return id ? this.getInstall(id) : null;
  }

  async putInstall(record: InstallRecord): Promise<void> {
    await this.storage.put(`install:${record.id}`, record);
    await this.storage.put(`thumb:${record.thumbprint}`, record.id);
  }

  async deleteInstall(id: string, thumbprint: string): Promise<void> {
    await this.storage.delete(`install:${id}`);
    await this.storage.delete(`thumb:${thumbprint}`);
  }

  async deleteThumbprint(thumbprint: string): Promise<void> {
    await this.storage.delete(`thumb:${thumbprint}`);
  }

  async createInvite(record: InviteRecord): Promise<void> {
    await this.storage.put(`invite:${record.codeHash}`, record);
  }

  async consumeInvite(codeHash: string, installId: string, now: number): Promise<boolean> {
    const invite = await this.storage.get<InviteRecord>(`invite:${codeHash}`);
    if (!invite) return false;
    if (invite.usedAt) {
      // Ripresa: stessa installazione, entro la finestra. La chiave è la
      // stessa (id deterministico dal thumbprint + prova di possesso a
      // monte), quindi non è un secondo riscatto.
      return invite.usedBy === installId
        && invite.usedAt > now - INVITE_RESUME_WINDOW_MS;
    }
    if (invite.expiresAt <= now) return false;
    invite.usedAt = now;
    invite.usedBy = installId;
    await this.storage.put(`invite:${codeHash}`, invite);
    return true;
  }

  async consumeNonce(jti: string, expiresAt: number, now: number): Promise<boolean> {
    const key = `nonce:${jti}`;
    if (await this.storage.get<number>(key)) return false;
    await this.storage.put(key, expiresAt);
    // Pulizia opportunistica dei nonce scaduti: sono pochi (uno per
    // provisioning/rinnovo) e la lista resta corta.
    const all = await this.storage.list<number>({ prefix: 'nonce:' });
    for (const [k, exp] of all) {
      if (exp <= now) await this.storage.delete(k);
    }
    return true;
  }

  async countInstalls(): Promise<number> {
    const all = await this.storage.list<InstallRecord>({ prefix: 'install:' });
    return all.size;
  }

  // Audit minimo (niente IP, token, codici o chiavi): retention 90 giorni,
  // potatura opportunistica a ogni scrittura. In D1 sarebbe una tabella
  // con indice su at; qui chiavi audit:<ts>:<rand> con tetto di scansione.
  async audit(event: AuditEvent): Promise<void> {
    const key = `audit:${String(event.at).padStart(15, '0')}:${Math.random().toString(36).slice(2, 8)}`;
    await this.storage.put(key, event);
    const cutoff = event.at - 90 * 24 * 3600 * 1000;
    const all = await this.storage.list<AuditEvent>({ prefix: 'audit:' });
    for (const [k, v] of all) {
      if (v.at < cutoff) await this.storage.delete(k);
    }
  }

  async listAudit(limit: number): Promise<AuditEvent[]> {
    const all = await this.storage.list<AuditEvent>({ prefix: 'audit:' });
    return [...all.values()].sort((a, b) => b.at - a.at).slice(0, Math.max(1, Math.min(500, limit)));
  }

  async getAdminCredential(): Promise<AdminCredential | null> {
    return (await this.storage.get<AdminCredential>('admin:credential')) ?? null;
  }

  async putAdminCredential(cred: AdminCredential): Promise<void> {
    await this.storage.put('admin:credential', cred);
  }
}

// Adapter lato Worker verso il Durable Object: ogni metodo è una POST JSON
// interna. Il DO è raggiungibile solo dal Worker (nessuna route pubblica
// lo espone direttamente).
export interface RegistryStub {
  fetch(input: string, init?: RequestInit): Promise<Response>;
}

export function registryFromStub(stub: RegistryStub): InstallRegistry {
  async function call<T>(method: string, args: unknown[]): Promise<T> {
    const res = await stub.fetch('https://install-registry/internal', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method, args }),
    });
    if (!res.ok) throw new Error(`registry ${method} ${res.status}`);
    return (await res.json()) as T;
  }
  return {
    getInstall: (id) => call('getInstall', [id]),
    getInstallByThumbprint: (t) => call('getInstallByThumbprint', [t]),
    putInstall: async (r) => { await call('putInstall', [r]); },
    deleteInstall: async (id, t) => { await call('deleteInstall', [id, t]); },
    deleteThumbprint: async (t) => { await call('deleteThumbprint', [t]); },
    createInvite: async (r) => { await call('createInvite', [r]); },
    consumeInvite: (h, id, now) => call('consumeInvite', [h, id, now]),
    consumeNonce: (jti, exp, now) => call('consumeNonce', [jti, exp, now]),
    countInstalls: () => call('countInstalls', []),
    audit: async (e) => { await call('audit', [e]); },
    listAudit: (limit) => call('listAudit', [limit]),
    getAdminCredential: () => call('getAdminCredential', []),
    putAdminCredential: async (c) => { await call('putAdminCredential', [c]); },
  };
}

// Dispatch interno del Durable Object: solo metodi del registro, mai
// esposto fuori dal Worker.
export async function handleRegistryRequest(
  registry: InstallRegistry,
  request: Request,
): Promise<Response> {
  let body: { method?: unknown; args?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return new Response('bad json', { status: 400 });
  }
  const args = Array.isArray(body.args) ? body.args : [];
  const methods: Record<string, (...a: never[]) => Promise<unknown>> = {
    getInstall: (id: string) => registry.getInstall(id),
    getInstallByThumbprint: (t: string) => registry.getInstallByThumbprint(t),
    putInstall: (r: InstallRecord) => registry.putInstall(r),
    deleteInstall: (id: string, t: string) => registry.deleteInstall(id, t),
    deleteThumbprint: (t: string) => registry.deleteThumbprint(t),
    createInvite: (r: InviteRecord) => registry.createInvite(r),
    consumeInvite: (h: string, id: string, now: number) => registry.consumeInvite(h, id, now),
    consumeNonce: (jti: string, exp: number, now: number) => registry.consumeNonce(jti, exp, now),
    countInstalls: () => registry.countInstalls(),
    audit: (e: AuditEvent) => registry.audit(e),
    listAudit: (limit: number) => registry.listAudit(limit),
    getAdminCredential: () => registry.getAdminCredential(),
    putAdminCredential: (c: AdminCredential) => registry.putAdminCredential(c),
  };
  const fn = typeof body.method === 'string' ? methods[body.method] : undefined;
  if (!fn) return new Response('unknown method', { status: 400 });
  const result = await fn(...(args as never[]));
  return new Response(JSON.stringify(result ?? null), {
    headers: { 'content-type': 'application/json' },
  });
}


// --- Registro D1 (produzione) ---------------------------------------------
// Schema: cloud/relay/schema.sql. Il record installazione viaggia come JSON
// (record_json) con colonne indicizzate per id/thumbprint/stato: le query
// sono poche e dichiarate qui, così i test possono usare un fake D1 che
// riconosce esattamente queste forme. Atomicità:
// - riscatto invito: UPDATE condizionale su consumed_at IS NULL;
// - anti-replay nonce: INSERT OR IGNORE su chiave primaria;
// - in entrambi i casi conta meta.changes, mai un read-then-write.
export interface D1PreparedLike {
  bind(...values: unknown[]): {
    first<T>(): Promise<T | null>;
    all<T>(): Promise<{ results: T[] }>;
    run(): Promise<{ meta: { changes: number } }>;
  };
}
export interface D1Like {
  prepare(sql: string): D1PreparedLike;
}

export class D1InstallRegistry implements InstallRegistry {
  constructor(private readonly db: D1Like) {}

  async getInstall(id: string): Promise<InstallRecord | null> {
    const row = await this.db.prepare(
      'SELECT record_json FROM installs WHERE id = ?',
    ).bind(id).first<{ record_json: string }>();
    return row ? JSON.parse(row.record_json) as InstallRecord : null;
  }

  async getInstallByThumbprint(thumbprint: string): Promise<InstallRecord | null> {
    const row = await this.db.prepare(
      'SELECT record_json FROM installs WHERE thumbprint = ?',
    ).bind(thumbprint).first<{ record_json: string }>();
    return row ? JSON.parse(row.record_json) as InstallRecord : null;
  }

  async putInstall(record: InstallRecord): Promise<void> {
    await this.db.prepare(
      `INSERT INTO installs (id, thumbprint, status, generation, record_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET thumbprint = excluded.thumbprint,
         status = excluded.status, generation = excluded.generation,
         record_json = excluded.record_json, updated_at = excluded.updated_at`,
    ).bind(
      record.id, record.thumbprint, record.status, record.generation,
      JSON.stringify(record), record.lastSeenAt,
    ).run();
  }

  async deleteInstall(id: string, _thumbprint: string): Promise<void> {
    await this.db.prepare('DELETE FROM installs WHERE id = ?').bind(id).run();
  }

  async deleteThumbprint(thumbprint: string): Promise<void> {
    // La riga resta (storico/revoca), ma la vecchia chiave non risolve più.
    await this.db.prepare(
      "UPDATE installs SET thumbprint = '' WHERE thumbprint = ?",
    ).bind(thumbprint).run();
  }

  async createInvite(record: InviteRecord): Promise<void> {
    await this.db.prepare(
      'INSERT INTO invites (code_hash, expires_at, consumed_at, consumed_by) VALUES (?, ?, NULL, NULL)',
    ).bind(record.codeHash, record.expiresAt).run();
  }

  async consumeInvite(codeHash: string, installId: string, now: number): Promise<boolean> {
    // Atomico: primo riscatto entro scadenza, oppure ripresa della stessa
    // installazione entro la finestra (consumed_at originale preservato).
    const res = await this.db.prepare(
      `UPDATE invites SET consumed_at = COALESCE(consumed_at, ?), consumed_by = ?
       WHERE code_hash = ? AND ((consumed_at IS NULL AND expires_at > ?)
         OR (consumed_by = ? AND consumed_at > ?))`,
    ).bind(now, installId, codeHash, now, installId, now - INVITE_RESUME_WINDOW_MS).run();
    return res.meta.changes === 1;
  }

  async consumeNonce(jti: string, expiresAt: number, now: number): Promise<boolean> {
    await this.db.prepare('DELETE FROM nonces WHERE expires_at <= ?').bind(now).run();
    const res = await this.db.prepare(
      'INSERT OR IGNORE INTO nonces (jti, expires_at) VALUES (?, ?)',
    ).bind(jti, expiresAt).run();
    return res.meta.changes === 1;
  }

  async countInstalls(): Promise<number> {
    const row = await this.db.prepare(
      'SELECT COUNT(*) AS n FROM installs',
    ).bind().first<{ n: number }>();
    return row?.n ?? 0;
  }

  async audit(event: AuditEvent): Promise<void> {
    await this.db.prepare(
      'INSERT INTO audit (at, type, install_id, outcome) VALUES (?, ?, ?, ?)',
    ).bind(event.at, event.type, event.installId ?? null, event.outcome).run();
    await this.db.prepare('DELETE FROM audit WHERE at < ?')
      .bind(event.at - 90 * 24 * 3600 * 1000).run();
  }

  async listAudit(limit: number): Promise<AuditEvent[]> {
    const capped = Math.max(1, Math.min(500, Math.floor(limit) || 100));
    const { results } = await this.db.prepare(
      'SELECT at, type, install_id, outcome FROM audit ORDER BY at DESC LIMIT ?',
    ).bind(capped).all<{ at: number; type: AuditEvent['type']; install_id: string | null; outcome: AuditEvent['outcome'] }>();
    return results.map((r) => ({
      at: r.at, type: r.type, outcome: r.outcome,
      ...(r.install_id ? { installId: r.install_id } : {}),
    }));
  }

  async getAdminCredential(): Promise<AdminCredential | null> {
    const row = await this.db.prepare(
      'SELECT record_json FROM admin_credential WHERE id = 1',
    ).bind().first<{ record_json: string }>();
    return row ? JSON.parse(row.record_json) as AdminCredential : null;
  }

  async putAdminCredential(cred: AdminCredential): Promise<void> {
    await this.db.prepare(
      `INSERT INTO admin_credential (id, record_json) VALUES (1, ?)
       ON CONFLICT(id) DO UPDATE SET record_json = excluded.record_json`,
    ).bind(JSON.stringify(cred)).run();
  }
}

// --- Codifica e firma -----------------------------------------------------

const enc = new TextEncoder();
const dec = new TextDecoder();

export function base64UrlEncode(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlDecode(raw: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(raw) || raw.length > 8192) return null;
  try {
    const b64 = raw.replace(/-/g, '+').replace(/_/g, '/')
      + '='.repeat((4 - (raw.length % 4)) % 4);
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'],
  );
}

export type TokenType = 'access' | 'media' | 'challenge' | 'refresh' | 'admin';

export interface InstallTokenPayload {
  typ: TokenType;
  kid?: string; // chiave di firma; assente solo nei token pre-rotazione
  sub: string; // install id (challenge: '' o install id atteso)
  gen: number;
  iat: number; // secondi
  exp: number; // secondi
  jti: string;
  purpose?: string; // solo challenge: register|refresh|rotate|revoke
  res?: string; // solo media: sha256 hex dell'URL target esatto
  fam?: string; // solo refresh: id famiglia
  ctr?: number; // solo refresh: contatore rotazione
}

function randomId(bytes = 18): string {
  return base64UrlEncode(crypto.getRandomValues(new Uint8Array(bytes)));
}

// Rotazione chiave di firma (review Sasha): ogni token porta il kid della
// chiave che lo ha firmato. In rotazione la chiave vecchia resta come
// "previous" solo in verifica, per la durata massima del token più lungo
// in circolazione (refresh 30 giorni; access 24h, ticket 10 min, admin
// 15 min, challenge 5 min), poi si rimuove. Senza overlap, ruotare
// l'unica HMAC invaliderebbe access/refresh/ticket/sessioni admin vivi.
export interface SigningKeySet {
  current: { kid: string; secret: string };
  previous?: { kid: string; secret: string };
}

export function validSigningKid(kid: unknown): kid is string {
  return typeof kid === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(kid);
}

export async function signInstallToken(
  keys: SigningKeySet,
  payload: Omit<InstallTokenPayload, 'jti' | 'kid'> & { jti?: string },
): Promise<string> {
  const full: InstallTokenPayload = {
    ...payload, kid: keys.current.kid, jti: payload.jti ?? randomId(12),
  };
  const body = base64UrlEncode(enc.encode(JSON.stringify(full)));
  const key = await hmacKey(keys.current.secret);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`oplay-relay/v1.${body}`));
  return `v1.${body}.${base64UrlEncode(new Uint8Array(sig))}`;
}

export async function verifyInstallToken(
  keys: SigningKeySet,
  token: string | null,
  expectedType: TokenType,
  nowSeconds: number,
): Promise<InstallTokenPayload | null> {
  if (!token || token.length > 2048) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return null;
  const sig = base64UrlDecode(parts[2]);
  const raw = base64UrlDecode(parts[1]);
  if (!sig || !raw) return null;
  let payload: InstallTokenPayload;
  try {
    payload = JSON.parse(dec.decode(raw)) as InstallTokenPayload;
  } catch {
    return null;
  }
  // Il kid nel payload (non ancora fidato) seleziona SOLO quale chiave
  // provare: kid sconosciuto = rifiuto, mai fallback alla corrente.
  // Token legacy senza kid (emessi prima dell'introduzione del kid):
  // in overlap si prova la precedente, poi la corrente.
  let candidates: { kid: string; secret: string }[];
  if (payload.kid === undefined) {
    candidates = keys.previous ? [keys.previous, keys.current] : [keys.current];
  } else if (validSigningKid(payload.kid) && payload.kid === keys.current.kid) {
    candidates = [keys.current];
  } else if (keys.previous && payload.kid === keys.previous.kid) {
    candidates = [keys.previous];
  } else {
    return null;
  }
  let verified = false;
  for (const candidate of candidates) {
    const key = await hmacKey(candidate.secret);
    verified = await crypto.subtle.verify(
      'HMAC', key, sig as BufferSource, enc.encode(`oplay-relay/v1.${parts[1]}`),
    ).catch(() => false);
    if (verified) break;
  }
  if (!verified) return null;
  if (payload.typ !== expectedType) return null;
  if (typeof payload.sub !== 'string' || typeof payload.gen !== 'number'
    || typeof payload.iat !== 'number' || typeof payload.exp !== 'number'
    || typeof payload.jti !== 'string') return null;
  // Tolleranza clock skew piccola e dichiarata: 60s.
  if (payload.exp <= nowSeconds - 60 || payload.iat > nowSeconds + 60) return null;
  const maxLife = expectedType === 'refresh' ? 31 * 24 * 3600 : 24 * 3600 + 300;
  if (payload.exp - payload.iat > maxLife) return null;
  return payload;
}

// --- Chiave pubblica installazione ----------------------------------------

export function parsePublicJwk(raw: unknown): InstallRecord['publicJwk'] | null {
  if (!raw || typeof raw !== 'object') return null;
  const j = raw as Record<string, unknown>;
  if (j.kty !== 'EC' || j.crv !== 'P-256') return null;
  if (typeof j.x !== 'string' || typeof j.y !== 'string') return null;
  const x = base64UrlDecode(j.x);
  const y = base64UrlDecode(j.y);
  // Coordinate P-256: 32 byte ciascuna, niente forme alternative.
  if (!x || !y || x.length !== 32 || y.length !== 32) return null;
  return { kty: 'EC', crv: 'P-256', x: j.x, y: j.y };
}

export async function publicKeyThumbprint(jwk: InstallRecord['publicJwk']): Promise<string> {
  return sha256Hex(`oplay-relay-key/v1.${jwk.x}.${jwk.y}`);
}

// Messaggio canonico firmato dal client per prova di possesso. Deve restare
// identico lato client (relayIdentity.ts): cambiare formato = nuova versione.
export function possessionMessage(purpose: string, challengeToken: string, extra: string): string {
  return ['oplay-relay/v1', purpose, challengeToken, extra].join('\n');
}

export async function verifyPossession(
  jwk: InstallRecord['publicJwk'],
  message: string,
  signatureB64Url: string,
): Promise<boolean> {
  const sig = base64UrlDecode(signatureB64Url);
  // Firma ECDSA P-256 in formato raw r||s (WebCrypto): 64 byte esatti.
  if (!sig || sig.length !== 64) return false;
  try {
    const key = await crypto.subtle.importKey(
      'jwk', { ...jwk, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'],
    );
    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' }, key, sig as BufferSource, enc.encode(message),
    );
  } catch {
    return false;
  }
}

// Id installazione deterministico dal thumbprint della chiave: un retry
// di registrazione con la stessa chiave (risposta persa, scrittura
// fallita dopo il riscatto invito) ritrova la stessa installazione e può
// riprendere il riscatto, invece di bruciare l'invito con un id casuale
// nuovo. L'id non è un segreto: viaggia in chiaro nei token.
export async function installIdForThumbprint(thumbprint: string): Promise<string> {
  const digest = await sha256Hex(`oplay-relay-install-id/v1.${thumbprint}`);
  return `inst_${digest.slice(0, 36)}`;
}

export function newInviteCode(): string {
  // 144 bit, monouso, mostrato una volta a chi lo genera (admin/operatore).
  return `opinv_${randomId(18)}`;
}

// Confronto segreti a tempo costante sulla lunghezza attesa: usato per il
// token admin operatore (mai per credenziali client, che sono firmate).
export function secretMatches(provided: string | null, expected: string): boolean {
  if (!provided || !expected || provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}
