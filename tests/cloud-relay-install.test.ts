import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker, { RelayInstallRegistry } from '../cloud/relay/src/worker';
import {
  D1InstallRegistry, base64UrlEncode, possessionMessage, publicKeyThumbprint,
  sha256Hex, type D1Like, type RegistryStorage,
} from '../cloud/relay/src/installAuth';
import { CLIENT_HEADER, CLIENT_VALUE, INSTALL_TOKEN_HEADER } from '../cloud/relay/src/contract';

// Token per installazione vero (Fase 2.5): invito monouso, chiave P-256 sul
// dispositivo, access 24h, refresh famiglia 30 giorni rotante con prova di
// possesso, revoca ~60s, ticket media 10 minuti, admin passkey, registro D1.
// Segreti qui sotto sono valori di test locali, mai reali.

const RELAY = 'https://oplay-relay.example.workers.dev';
const SEARCH = 'https://www.youtube.com/youtubei/v1/search';
const MEDIA = 'https://rr1---sn-abc.googlevideo.com/videoplayback?x=1';
const SIGNING = 'chiave-firma-di-test-lunga-almeno-32-caratteri';
const ADMIN = 'token-bootstrap-admin-di-test-lungo-32+';

function fakeStorage(): RegistryStorage {
  const map = new Map<string, unknown>();
  return {
    get: async <T>(k: string) => map.get(k) as T | undefined,
    put: async (k, v) => { map.set(k, v); },
    delete: async (k) => map.delete(k),
    list: async <T>({ prefix }: { prefix: string }) => new Map(
      [...map.entries()].filter(([k]) => k.startsWith(prefix)) as [string, T][],
    ),
  };
}

function makeEnv(extra: Record<string, unknown> = {}): Record<string, unknown> {
  const registry = new RelayInstallRegistry({ storage: fakeStorage() });
  return {
    API_RATE: { limit: vi.fn(async () => ({ success: true })) },
    MEDIA_RATE: { limit: vi.fn(async () => ({ success: true })) },
    INSTALL_REGISTRY: {
      idFromName: () => 'registry',
      get: () => ({ fetch: (input: string, init?: RequestInit) => registry.fetch(new Request(input, init)) }),
    },
    RELAY_TOKEN_SIGNING_KEY: SIGNING,
    RELAY_ADMIN_TOKEN: ADMIN,
    RELAY_ENROLLMENT_MODE: 'invite',
    ...extra,
  };
}

function tokenPayload(token: string): Record<string, unknown> {
  const body = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
  return JSON.parse(atob(body)) as Record<string, unknown>;
}

let ipSeq = 100;
async function post(
  env: Record<string, unknown>, path: string, body: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<{ status: number; data: Record<string, unknown>; res: Response }> {
  const res = await worker.fetch(new Request(`${RELAY}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      [CLIENT_HEADER]: CLIENT_VALUE,
      'cf-connecting-ip': `203.0.113.${ipSeq++}`,
      origin: RELAY,
      ...headers,
    },
    body: JSON.stringify(body),
  }), env);
  const data = await res.clone().json().catch(() => ({})) as Record<string, unknown>;
  return { status: res.status, data, res };
}

interface Device {
  pair: CryptoKeyPair;
  publicJwk: { kty: 'EC'; crv: 'P-256'; x: string; y: string };
  installId: string;
  accessToken: string;
  refreshToken: string;
}

async function newKey(): Promise<{ pair: CryptoKeyPair; publicJwk: Device['publicJwk'] }> {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'],
  );
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  return {
    pair,
    publicJwk: { kty: 'EC', crv: 'P-256', x: String(jwk.x), y: String(jwk.y) },
  };
}

async function sign(
  key: CryptoKey, purpose: string, challenge: string, extra: string,
): Promise<string> {
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' }, key,
    new TextEncoder().encode(possessionMessage(purpose, challenge, extra)),
  );
  return base64UrlEncode(new Uint8Array(sig));
}

async function makeInvite(
  env: Record<string, unknown>, kind: 'qr' | 'link' = 'link',
  auth: string = ADMIN,
): Promise<{ code: string; minutes: number }> {
  const out = await post(env, '/install/admin/invite', { kind }, {
    authorization: `Bearer ${auth}`,
  });
  expect(out.status).toBe(201);
  return {
    code: String(out.data.inviteCode),
    minutes: Number(out.data.expiresInMinutes),
  };
}

async function registerDevice(
  env: Record<string, unknown>, inviteCode: string,
): Promise<Device> {
  const { pair, publicJwk } = await newKey();
  const ch = await post(env, '/install/challenge', { purpose: 'register' });
  const challenge = String(ch.data.challenge);
  const signature = await sign(
    pair.privateKey, 'register', challenge, await publicKeyThumbprint(publicJwk),
  );
  const out = await post(env, '/install/register', {
    publicKey: publicJwk, challenge, signature, inviteCode, label: 'test',
  });
  expect(out.status).toBe(201);
  return {
    pair, publicJwk,
    installId: String(out.data.installId),
    accessToken: String(out.data.accessToken),
    refreshToken: String(out.data.refreshToken),
  };
}

async function refreshDevice(
  env: Record<string, unknown>, device: Device, refreshToken = device.refreshToken,
): Promise<{ status: number; data: Record<string, unknown>; res: Response }> {
  const ch = await post(env, '/install/challenge', {
    purpose: 'refresh', installId: device.installId,
  });
  const challenge = String(ch.data.challenge);
  const signature = await sign(device.pair.privateKey, 'refresh', challenge, device.installId);
  return post(env, '/install/token', {
    installId: device.installId, challenge, signature, refreshToken,
  });
}

function proxyReq(headers: Record<string, string> = {}): Request {
  return new Request(`${RELAY}/proxy?url=${encodeURIComponent(SEARCH)}`, {
    headers: {
      [CLIENT_HEADER]: CLIENT_VALUE,
      'cf-connecting-ip': `203.0.113.${ipSeq++}`,
      ...headers,
    },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('provisioning a invito monouso', () => {
  it('senza invito 403, con invito 201 + cookie media, invito riusato 403', async () => {
    const env = makeEnv();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok')));
    const { pair, publicJwk } = await newKey();
    const ch = await post(env, '/install/challenge', { purpose: 'register' });
    const challenge = String(ch.data.challenge);
    const signature = await sign(
      pair.privateKey, 'register', challenge, await publicKeyThumbprint(publicJwk),
    );
    const noInvite = await post(env, '/install/register', {
      publicKey: publicJwk, challenge, signature,
    });
    expect(noInvite.status).toBe(403);
    expect(noInvite.data.error).toBe('invite_required');

    const { code, minutes } = await makeInvite(env, 'qr');
    expect(minutes).toBe(15); // QR di persona
    const device = await registerDevice(env, code);
    expect(device.installId).toMatch(/^inst_/);
    expect(device.accessToken).toMatch(/^v1\./);

    // Lo stesso invito non registra una seconda installazione.
    const second = await newKey();
    const ch2 = await post(env, '/install/challenge', { purpose: 'register' });
    const challenge2 = String(ch2.data.challenge);
    const sig2 = await sign(
      second.pair.privateKey, 'register', challenge2,
      await publicKeyThumbprint(second.publicJwk),
    );
    const reuse = await post(env, '/install/register', {
      publicKey: second.publicJwk, challenge: challenge2, signature: sig2,
      inviteCode: code,
    });
    expect(reuse.status).toBe(403);
    expect(reuse.data.error).toBe('invite_invalid');

    // Link remoto: 24 ore.
    expect((await makeInvite(env, 'link')).minutes).toBe(24 * 60);
  });

  it('challenge anti-replay: stessa challenge firmata due volte = 401', async () => {
    const env = makeEnv();
    const { code } = await makeInvite(env);
    const { pair, publicJwk } = await newKey();
    const ch = await post(env, '/install/challenge', { purpose: 'register' });
    const challenge = String(ch.data.challenge);
    const signature = await sign(
      pair.privateKey, 'register', challenge, await publicKeyThumbprint(publicJwk),
    );
    const body = { publicKey: publicJwk, challenge, signature, inviteCode: code };
    expect((await post(env, '/install/register', body)).status).toBe(201);
    expect((await post(env, '/install/register', body)).status).toBe(401);
  });

  it('scrittura installazione fallita dopo riscatto: stessa chiave+invito riprende', async () => {
    // Storage che fallisce la prima scrittura dell'installazione: senza
    // ripresa l'invito sarebbe bruciato e la registrazione incompleta.
    const inner = fakeStorage();
    let failInstallPut = true;
    const flaky: RegistryStorage = {
      ...inner,
      put: async (k, v) => {
        if (failInstallPut && k.startsWith('install:')) {
          failInstallPut = false;
          throw new Error('storage giù (test)');
        }
        return inner.put(k, v);
      },
    };
    const registry = new RelayInstallRegistry({ storage: flaky });
    const env = makeEnv({
      INSTALL_REGISTRY: {
        idFromName: () => 'registry',
        get: () => ({
          fetch: (input: string, init?: RequestInit) => registry.fetch(new Request(input, init)),
        }),
      },
    });
    const { code } = await makeInvite(env);
    const { pair, publicJwk } = await newKey();
    const attempt = async (): Promise<{ status: number; data: Record<string, unknown> }> => {
      const ch = await post(env, '/install/challenge', { purpose: 'register' });
      const challenge = String(ch.data.challenge);
      const signature = await sign(
        pair.privateKey, 'register', challenge, await publicKeyThumbprint(publicJwk),
      );
      return post(env, '/install/register', {
        publicKey: publicJwk, challenge, signature, inviteCode: code,
      });
    };
    expect((await attempt()).status).toBe(503);
    // Stessa chiave, stesso invito: ripresa, registrazione completata.
    const resumed = await attempt();
    expect(resumed.status).toBe(201);
    expect(String(resumed.data.installId)).toMatch(/^inst_/);
    // Un'altra chiave non può riusare l'invito consumato/ripreso.
    const other = await newKey();
    const ch = await post(env, '/install/challenge', { purpose: 'register' });
    const challenge = String(ch.data.challenge);
    const signature = await sign(
      other.pair.privateKey, 'register', challenge,
      await publicKeyThumbprint(other.publicJwk),
    );
    const reuse = await post(env, '/install/register', {
      publicKey: other.publicJwk, challenge, signature, inviteCode: code,
    });
    expect(reuse.status).toBe(403);
    expect(reuse.data.error).toBe('invite_invalid');
  });

  it('enforcement: access valido 200 mai inoltrato, assente 401, dual-mode anonimo 200', async () => {
    const env = makeEnv({ RELAY_REQUIRE_INSTALL_TOKEN: 'true' });
    const upstream = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', upstream);
    const device = await registerDevice(env, (await makeInvite(env)).code);
    expect((await worker.fetch(proxyReq(), env)).status).toBe(401);
    expect((await worker.fetch(
      proxyReq({ [INSTALL_TOKEN_HEADER]: 'v1.finto.finto' }), env,
    )).status).toBe(401);
    const ok = await worker.fetch(
      proxyReq({ [INSTALL_TOKEN_HEADER]: device.accessToken }), env,
    );
    expect(ok.status).toBe(200);
    const init = (upstream.mock.calls.at(-1) as unknown[])[1] as RequestInit;
    expect(new Headers(init.headers).get(INSTALL_TOKEN_HEADER)).toBeNull();
    // Dual-mode: enforcement spento, client vecchio anonimo compatibile.
    const dual = makeEnv();
    expect((await worker.fetch(proxyReq(), dual)).status).toBe(200);
  });
});

describe('refresh rotante, riuso, rotazione, revoca', () => {
  it('refresh ruota; retry precedente in grace idempotente, riuso dopo grace revoca', async () => {
    const env = makeEnv();
    const device = await registerDevice(env, (await makeInvite(env)).code);
    const first = await refreshDevice(env, device);
    expect(first.status).toBe(200);
    const rotated = String(first.data.refreshToken);
    expect(rotated).not.toBe(device.refreshToken);
    // Risposta persa: retry col refresh precedente entro la grace breve,
    // con prova di possesso. Idempotente: stesso refresh corrente
    // riemesso, nessuna revoca, retry ripetuti stabili.
    const retry = await refreshDevice(env, device, device.refreshToken);
    expect(retry.status).toBe(200);
    expect(String(retry.data.refreshToken)).toBe(rotated);
    const retry2 = await refreshDevice(env, device, device.refreshToken);
    expect(retry2.status).toBe(200);
    expect(String(retry2.data.refreshToken)).toBe(rotated);
    // Il refresh corrente resta valido dopo i retry in grace.
    const current = await refreshDevice(env, device, rotated);
    expect(current.status).toBe(200);
    // Oltre la grace (120s) il refresh vecchio è riuso = possibile furto:
    // revoca l'intera famiglia.
    const realNow = Date.now;
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 121_000);
    const reuse = await refreshDevice(env, device, device.refreshToken);
    expect(reuse.status).toBe(403);
    expect(reuse.data.error).toBe('refresh_reuse_detected');
    const after = await refreshDevice(env, device, String(current.data.refreshToken));
    expect(after.status).toBe(403);
    expect(after.data.error).toBe('install_revoked');
  });

  it('revoca admin effettiva dopo la cache 60s; prima resta dichiarata', async () => {
    const env = makeEnv({ RELAY_REQUIRE_INSTALL_TOKEN: 'true' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok')));
    const device = await registerDevice(env, (await makeInvite(env)).code);
    const headers = { [INSTALL_TOKEN_HEADER]: device.accessToken };
    expect((await worker.fetch(proxyReq(headers), env)).status).toBe(200);
    const revoked = await post(env, '/install/admin/revoke', {
      installId: device.installId,
    }, { authorization: `Bearer ${ADMIN}` });
    expect(revoked.status).toBe(200);
    const realNow = Date.now;
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 61_000);
    expect((await worker.fetch(proxyReq(headers), env)).status).toBe(403);
  });

  it('rotazione chiave: nuova generazione, vecchia chiave non rinnova', async () => {
    const env = makeEnv();
    const device = await registerDevice(env, (await makeInvite(env)).code);
    const next = await newKey();
    const ch = await post(env, '/install/challenge', {
      purpose: 'rotate', installId: device.installId,
    });
    const challenge = String(ch.data.challenge);
    const signature = await sign(
      device.pair.privateKey, 'rotate', challenge,
      await publicKeyThumbprint(next.publicJwk),
    );
    const newSignature = await sign(
      next.pair.privateKey, 'rotate-new', challenge, device.installId,
    );
    const out = await post(env, '/install/rotate', {
      installId: device.installId, newPublicKey: next.publicJwk,
      challenge, signature, newSignature,
    });
    expect(out.status).toBe(200);
    expect(out.data.generation).toBe(2);
    // La vecchia chiave non può più rinnovare.
    const stale = await refreshDevice(env, {
      ...device, refreshToken: String(out.data.refreshToken),
    });
    expect(stale.status).toBe(401);
  });

  it('auto-revoca firmata', async () => {
    const env = makeEnv();
    const device = await registerDevice(env, (await makeInvite(env)).code);
    const ch = await post(env, '/install/challenge', {
      purpose: 'revoke', installId: device.installId,
    });
    const challenge = String(ch.data.challenge);
    const signature = await sign(
      device.pair.privateKey, 'revoke', challenge, device.installId,
    );
    const out = await post(env, '/install/revoke', {
      installId: device.installId, challenge, signature,
    });
    expect(out.status).toBe(200);
    expect((await refreshDevice(env, device)).status).toBe(403);
  });
});

describe('rotazione chiave di firma con kid e overlap', () => {
  it('token vecchi validi in overlap, nuovi col nuovo kid, fine overlap li chiude', async () => {
    const env = makeEnv({ RELAY_REQUIRE_INSTALL_TOKEN: 'true' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok')));
    const device = await registerDevice(env, (await makeInvite(env)).code);
    expect(tokenPayload(device.accessToken).kid).toBe('k1');
    // Rotazione: nuova chiave corrente k2, vecchia k1 solo in verifica.
    env.RELAY_TOKEN_SIGNING_KEY = 'nuova-chiave-firma-di-test-lunga-32+caratteri';
    env.RELAY_TOKEN_SIGNING_KID = 'k2';
    env.RELAY_TOKEN_SIGNING_KEY_PREVIOUS = SIGNING;
    env.RELAY_TOKEN_SIGNING_KID_PREVIOUS = 'k1';
    // Access e refresh emessi con k1 restano validi in overlap.
    expect((await worker.fetch(
      proxyReq({ [INSTALL_TOKEN_HEADER]: device.accessToken }), env,
    )).status).toBe(200);
    const refreshed = await refreshDevice(env, device);
    expect(refreshed.status).toBe(200);
    expect(tokenPayload(String(refreshed.data.accessToken)).kid).toBe('k2');
    expect(tokenPayload(String(refreshed.data.refreshToken)).kid).toBe('k2');
    // Health dichiara kid corrente e overlap, senza segreti.
    const health = await (await worker.fetch(new Request(`${RELAY}/health`), env))
      .json() as Record<string, unknown>;
    expect(health.signingKid).toBe('k2');
    expect(health.previousSigningKidConfigured).toBe(true);
    expect(JSON.stringify(health)).not.toContain(SIGNING);
    // Fine overlap: rimossa la precedente, i token k1 non valgono più,
    // quelli k2 sì.
    delete env.RELAY_TOKEN_SIGNING_KEY_PREVIOUS;
    delete env.RELAY_TOKEN_SIGNING_KID_PREVIOUS;
    expect((await worker.fetch(
      proxyReq({ [INSTALL_TOKEN_HEADER]: device.accessToken }), env,
    )).status).toBe(401);
    expect((await worker.fetch(
      proxyReq({ [INSTALL_TOKEN_HEADER]: String(refreshed.data.accessToken) }), env,
    )).status).toBe(200);
    // Kid sconosciuto o config incoerente: mai fail-open.
    env.RELAY_TOKEN_SIGNING_KID_PREVIOUS = 'k1'; // previous senza secret
    const broken = await (await worker.fetch(new Request(`${RELAY}/health`), env))
      .json() as Record<string, unknown>;
    expect(broken.installAuthReady).toBe(false);
    expect(broken.signingKid).toBeNull();
  });
});

describe('canale media: cookie e ticket legato alla risorsa', () => {
  it('ticket 10 minuti solo per URL esatto; cookie HttpOnly same-origin', async () => {
    const env = makeEnv({ RELAY_REQUIRE_INSTALL_TOKEN: 'true' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('audio')));
    const device = await registerDevice(env, (await makeInvite(env)).code);
    const ticketOut = await post(env, '/install/media-ticket', { target: MEDIA }, {
      [INSTALL_TOKEN_HEADER]: device.accessToken,
    });
    expect(ticketOut.status).toBe(200);
    expect(ticketOut.data.expiresIn).toBe(600);
    const ticket = String(ticketOut.data.ticket);
    const mediaUrl = (target: string, t: string): string => `${RELAY}/media?url=${encodeURIComponent(target)}`
      + `&client=${encodeURIComponent(CLIENT_VALUE)}&media_ticket=${encodeURIComponent(t)}`;
    const ip = (): Record<string, string> => ({ 'cf-connecting-ip': `203.0.113.${ipSeq++}` });
    expect((await worker.fetch(new Request(mediaUrl(MEDIA, ticket), { headers: ip() }), env)).status).toBe(200);
    // Stesso ticket, altra risorsa: rifiutato.
    expect((await worker.fetch(
      new Request(mediaUrl(`${MEDIA}&other=1`, ticket), { headers: ip() }), env,
    )).status).toBe(401);
    // Cookie emesso a register/refresh: Path=/media HttpOnly SameSite=Strict.
    const refreshed = await refreshDevice(env, device);
    expect(refreshed.status).toBe(200);
    const cookie = refreshed.res.headers.get('set-cookie') || '';
    expect(cookie).toContain('oplay_relay_access=');
    expect(cookie).toContain('Path=/media');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    // E il cookie da solo autorizza /media in enforcement.
    const cookiePair = cookie.split(';')[0];
    expect((await worker.fetch(new Request(
      `${RELAY}/media?url=${encodeURIComponent(MEDIA)}&client=${encodeURIComponent(CLIENT_VALUE)}`,
      { headers: { ...ip(), cookie: cookiePair } },
    ), env)).status).toBe(200);
  });
});

// --- Admin passkey: vettori WebAuthn generati in locale --------------------
function cborHead(major: number, arg: number): number[] {
  if (arg < 24) return [(major << 5) | arg];
  if (arg < 256) return [(major << 5) | 24, arg];
  return [(major << 5) | 25, arg >> 8, arg & 0xff];
}
function cborBytes(b: Uint8Array): Uint8Array {
  return new Uint8Array([...cborHead(2, b.length), ...b]);
}
function cborText(t: string): Uint8Array {
  const b = new TextEncoder().encode(t);
  return new Uint8Array([...cborHead(3, b.length), ...b]);
}
function cborInt(n: number): Uint8Array {
  return n >= 0 ? new Uint8Array(cborHead(0, n)) : new Uint8Array(cborHead(1, -1 - n));
}
function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let pos = 0;
  for (const p of parts) { out.set(p, pos); pos += p.length; }
  return out;
}
function b64uDecode(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
function rawToDer(raw: Uint8Array): Uint8Array {
  const int = (b: Uint8Array): Uint8Array => {
    let v = b;
    while (v.length > 1 && v[0] === 0 && (v[1] & 0x80) === 0) v = v.slice(1);
    if (v[0] & 0x80) v = concat([new Uint8Array([0]), v]);
    return concat([new Uint8Array([0x02, v.length]), v]);
  };
  const body = concat([int(raw.slice(0, 32)), int(raw.slice(32))]);
  return concat([new Uint8Array([0x30, body.length]), body]);
}

describe('pagina admin standalone con passkey', () => {
  it('GET /admin: CSP stretta, nessuna risorsa esterna', async () => {
    const res = await worker.fetch(new Request(`${RELAY}/admin`), makeEnv());
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    const html = await res.text();
    expect(html).toContain('navigator.credentials');
    expect(html).not.toMatch(/src="https?:/);
  });

  it('registrazione passkey con bootstrap, login, invito con sessione', async () => {
    const env = makeEnv();
    const { pair, publicJwk } = await newKey();
    const credId = crypto.getRandomValues(new Uint8Array(32));
    const rpIdHash = new Uint8Array(await crypto.subtle.digest(
      'SHA-256', new TextEncoder().encode(new URL(RELAY).hostname),
    ));
    // Senza bootstrap/sessione la registrazione è chiusa.
    expect((await post(env, '/install/admin/passkey/register-options', {})).status).toBe(401);
    const opt = await post(env, '/install/admin/passkey/register-options', {}, {
      authorization: `Bearer ${ADMIN}`,
    });
    expect(opt.status).toBe(200);
    const challenge = String(opt.data.challenge);
    const cose = concat([
      new Uint8Array(cborHead(5, 5)),
      cborInt(1), cborInt(2), cborInt(3), cborInt(-7),
      cborInt(-1), cborInt(1),
      cborInt(-2), cborBytes(b64uDecode(publicJwk.x)),
      cborInt(-3), cborBytes(b64uDecode(publicJwk.y)),
    ]);
    const authData = concat([
      rpIdHash, new Uint8Array([0x45, 0, 0, 0, 0]), new Uint8Array(16),
      new Uint8Array([0, credId.length]), credId, cose,
    ]);
    const attestation = concat([
      new Uint8Array(cborHead(5, 3)),
      cborText('fmt'), cborText('none'),
      cborText('attStmt'), new Uint8Array(cborHead(5, 0)),
      cborText('authData'), cborBytes(authData),
    ]);
    const clientData = (type: string, ch: string): string => base64UrlEncode(
      new TextEncoder().encode(JSON.stringify({
        type,
        challenge: base64UrlEncode(new TextEncoder().encode(ch)),
        origin: RELAY, crossOrigin: false,
      })),
    );
    const reg = await post(env, '/install/admin/passkey/register', {
      challenge,
      attestationObject: base64UrlEncode(attestation),
      clientDataJSON: clientData('webauthn.create', challenge),
    }, { authorization: `Bearer ${ADMIN}` });
    expect(reg.status).toBe(201);

    const authOpt = await post(env, '/install/admin/passkey/auth-options', {});
    expect(authOpt.status).toBe(200);
    const authChallenge = String(authOpt.data.challenge);
    const assertAuthData = concat([
      rpIdHash, new Uint8Array([0x05, 0, 0, 0, 1]),
    ]);
    const cd = clientData('webauthn.get', authChallenge);
    const clientHash = new Uint8Array(await crypto.subtle.digest(
      'SHA-256', b64uDecode(cd) as BufferSource,
    ));
    const rawSig = new Uint8Array(await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey,
      concat([assertAuthData, clientHash]) as BufferSource,
    ));
    const auth = await post(env, '/install/admin/passkey/auth', {
      challenge: authChallenge,
      authenticatorData: base64UrlEncode(assertAuthData),
      clientDataJSON: cd,
      signature: base64UrlEncode(rawToDer(rawSig)),
    });
    expect(auth.status).toBe(200);
    const session = String(auth.data.adminToken);
    // La sessione passkey crea inviti; senza auth resta 401.
    expect((await makeInvite(env, 'link', session)).code).toMatch(/^opinv_/);
    expect((await post(env, '/install/admin/invite', { kind: 'link' })).status).toBe(401);
    // Dopo la passkey il bootstrap NON è più admin normale: inviti,
    // revoche, audit e sostituzione passkey col solo bootstrap = 401.
    for (const path of [
      '/install/admin/invite', '/install/admin/revoke', '/install/admin/audit',
      '/install/admin/passkey/register-options',
    ]) {
      const denied = await post(env, path, { kind: 'link' }, {
        authorization: `Bearer ${ADMIN}`,
      });
      expect(denied.status).toBe(401);
      expect(denied.data.error).toBe('bootstrap_disabled');
    }
    // Emergenza esplicita temporanea: scadenza entro 1 ora riapre il
    // bootstrap (auditato); scadenza passata o troppo lontana no.
    const nowSec = Math.floor(Date.now() / 1000);
    env.RELAY_ADMIN_EMERGENCY_UNTIL = String(nowSec + 7200);
    expect((await post(env, '/install/admin/invite', { kind: 'link' }, {
      authorization: `Bearer ${ADMIN}`,
    })).status).toBe(401);
    env.RELAY_ADMIN_EMERGENCY_UNTIL = String(nowSec + 600);
    expect((await makeInvite(env, 'link', ADMIN)).code).toMatch(/^opinv_/);
    env.RELAY_ADMIN_EMERGENCY_UNTIL = String(nowSec - 10);
    expect((await post(env, '/install/admin/invite', { kind: 'link' }, {
      authorization: `Bearer ${ADMIN}`,
    })).status).toBe(401);
    delete env.RELAY_ADMIN_EMERGENCY_UNTIL;
    // Audit visibile all'operatore, senza segreti.
    const audit = await post(env, '/install/admin/audit', { limit: 10 }, {
      authorization: `Bearer ${session}`,
    });
    expect(audit.status).toBe(200);
    expect(JSON.stringify(audit.data)).toContain('admin_passkey');
    expect(JSON.stringify(audit.data)).toContain('admin_emergency');
    expect(JSON.stringify(audit.data)).not.toContain(session);
  });
});

// --- Registro D1 con fake che riconosce le query dichiarate ---------------
function fakeD1(): D1Like {
  const installs = new Map<string, { thumbprint: string; record_json: string }>();
  const invites = new Map<string, { expires_at: number; consumed_at: number | null; consumed_by: string | null }>();
  const nonces = new Set<string>();
  const auditRows: { at: number; type: string; install_id: string | null; outcome: string }[] = [];
  let admin: string | null = null;
  return {
    prepare(sql: string) {
      const q = sql.replace(/\s+/g, ' ');
      return {
        bind(...args: unknown[]) {
          return {
            first: async <T>() => {
              if (q.includes('FROM installs WHERE id')) {
                const row = installs.get(String(args[0]));
                return (row ? { record_json: row.record_json } : null) as T | null;
              }
              if (q.includes('FROM installs WHERE thumbprint')) {
                const row = [...installs.values()].find((r) => r.thumbprint === args[0]);
                return (row ? { record_json: row.record_json } : null) as T | null;
              }
              if (q.includes('COUNT(*)')) return { n: installs.size } as T;
              if (q.includes('FROM admin_credential')) {
                return (admin ? { record_json: admin } : null) as T | null;
              }
              return null;
            },
            all: async <T>() => ({
              results: [...auditRows].sort((a, b) => b.at - a.at)
                .slice(0, Number(args[0])) as T[],
            }),
            run: async () => {
              let changes = 0;
              if (q.startsWith('INSERT INTO installs')) {
                installs.set(String(args[0]), {
                  thumbprint: String(args[1]), record_json: String(args[4]),
                });
                changes = 1;
              } else if (q.startsWith('DELETE FROM installs')) {
                changes = installs.delete(String(args[0])) ? 1 : 0;
              } else if (q.includes("SET thumbprint = ''")) {
                for (const row of installs.values()) {
                  if (row.thumbprint === args[0]) { row.thumbprint = ''; changes++; }
                }
              } else if (q.startsWith('INSERT INTO invites')) {
                invites.set(String(args[0]), {
                  expires_at: Number(args[1]), consumed_at: null, consumed_by: null,
                });
                changes = 1;
              } else if (q.startsWith('UPDATE invites')) {
                // args: now, installId, codeHash, now, installId, resumeFloor
                const row = invites.get(String(args[2]));
                if (row && ((row.consumed_at === null && row.expires_at > Number(args[3]))
                  || (row.consumed_by === String(args[4])
                    && row.consumed_at !== null && row.consumed_at > Number(args[5])))) {
                  row.consumed_at = row.consumed_at ?? Number(args[0]);
                  row.consumed_by = String(args[1]);
                  changes = 1;
                }
              } else if (q.startsWith('DELETE FROM nonces')) {
                changes = 0;
              } else if (q.startsWith('INSERT OR IGNORE INTO nonces')) {
                if (!nonces.has(String(args[0]))) { nonces.add(String(args[0])); changes = 1; }
              } else if (q.startsWith('INSERT INTO audit')) {
                auditRows.push({
                  at: Number(args[0]), type: String(args[1]),
                  install_id: (args[2] as string | null) ?? null,
                  outcome: String(args[3]),
                });
                changes = 1;
              } else if (q.startsWith('DELETE FROM audit')) {
                const before = auditRows.length;
                for (let i = auditRows.length - 1; i >= 0; i--) {
                  if (auditRows[i].at < Number(args[0])) auditRows.splice(i, 1);
                }
                changes = before - auditRows.length;
              } else if (q.startsWith('INSERT INTO admin_credential')) {
                admin = String(args[0]);
                changes = 1;
              }
              return { meta: { changes } };
            },
          };
        },
      };
    },
  };
}

describe('registro D1 (schema.sql)', () => {
  it('invito atomico, nonce anti-replay, audit con retention, passkey', async () => {
    const registry = new D1InstallRegistry(fakeD1());
    const codeHash = await sha256Hex('opinv_test');
    await registry.createInvite({ codeHash, expiresAt: 2000 });
    expect(await registry.consumeInvite(codeHash, 'inst_a', 1000)).toBe(true);
    expect(await registry.consumeInvite(codeHash, 'inst_b', 1000)).toBe(false);
    // Ripresa stessa installazione (scrittura fallita dopo il riscatto).
    expect(await registry.consumeInvite(codeHash, 'inst_a', 2000)).toBe(true);
    expect(await registry.consumeNonce('jti-1', 2000, 1000)).toBe(true);
    expect(await registry.consumeNonce('jti-1', 2000, 1000)).toBe(false);
    await registry.audit({ at: 1000, type: 'register', installId: 'inst_a', outcome: 'ok' });
    const now = 1000 + 91 * 24 * 3600 * 1000;
    await registry.audit({ at: now, type: 'refresh', installId: 'inst_a', outcome: 'ok' });
    const events = await registry.listAudit(10);
    expect(events).toHaveLength(1); // il vecchio è potato (retention 90g)
    expect(events[0].type).toBe('refresh');
    const { publicJwk } = await newKey();
    await registry.putAdminCredential({
      credentialId: 'cred-test', publicJwk, signCount: 3, createdAt: now,
    });
    expect((await registry.getAdminCredential())?.signCount).toBe(3);
  });

  it('health dichiara registro e modalità enrollment', async () => {
    const res = await worker.fetch(new Request(`${RELAY}/health`), makeEnv());
    const data = await res.json() as Record<string, unknown>;
    expect(data.enrollmentMode).toBe('invite');
    expect(data.installAuthReady).toBe(true);
    expect(data.registryKind).toBe('durable-object');
    expect(data.requireInstallToken).toBe(false);
  });

  it('wrangler senza placeholder D1; senza binding registro health onesto', async () => {
    const wrangler = readFileSync('cloud/relay/wrangler.jsonc', 'utf8');
    expect(wrangler).not.toContain('REPLACE_AFTER_D1_CREATE');
    // Nessun database_id attivo (solo esempio commentato).
    expect(wrangler).not.toMatch(/^\s*"database_id"/m);
    expect(wrangler).not.toMatch(/^\s*"d1_databases"/m);
    const env = makeEnv();
    delete env.INSTALL_REGISTRY;
    const res = await worker.fetch(new Request(`${RELAY}/health`), env);
    const data = await res.json() as Record<string, unknown>;
    expect(data.installAuthReady).toBe(false);
    expect(data.registryKind).toBe('none');
  });
});
