// Relay cloud per la modalità "senza PC" dei browser (iPhone Safari incluso).
// Non è un proxy aperto: accetta solo host YouTube/googlevideo necessari a
// Innertube, riscrive gli header che i browser non possono impostare e applica
// rate-limit per IP. I byte audio passano in streaming, senza bufferizzazione.
//
// Fase 2.5: tetti reali sui byte (richiesta letta a chunk fino al cap,
// risposta contata in streaming, non fidandosi del Content-Length
// dichiarato), budget byte/minuto e banda byte/secondo per IP (best-effort
// in-isolate: gli isolate Cloudflare sono effimeri e multipli, quindi è un
// freno anti-abuso, non una quota contabile), comportamento fail-closed
// configurabile e contratto host/header validato. Limiti e interruttori
// sono env var del Worker: vedi contract.ts e cloud/relay/README.md.

export interface RateLimiterBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface DurableObjectNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(input: string, init?: RequestInit): Promise<Response> };
}

export interface RelayEnv {
  API_RATE?: RateLimiterBinding;
  MEDIA_RATE?: RateLimiterBinding;
  // Registro installazioni: D1 in produzione (INSTALL_DB, schema.sql),
  // Durable Object come ripiego/test. Revoca/rotazione/inviti/passkey admin.
  INSTALL_DB?: D1Like;
  INSTALL_REGISTRY?: DurableObjectNamespaceLike;
  // Segreti (wrangler secret), mai in vars/log/git:
  // - firma access token/challenge/ticket media;
  // - admin operatore per inviti e revoca di installazioni altrui.
  RELAY_TOKEN_SIGNING_KEY?: string;
  // Kid della chiave corrente (var, non segreto) e chiave precedente in
  // overlap di rotazione: secret + kid, solo verifica, da rimuovere dopo
  // la vita massima dei token emessi con la vecchia chiave (refresh 30g).
  RELAY_TOKEN_SIGNING_KID?: string;
  RELAY_TOKEN_SIGNING_KEY_PREVIOUS?: string;
  RELAY_TOKEN_SIGNING_KID_PREVIOUS?: string;
  RELAY_ADMIN_TOKEN?: string;
  // Finestra di emergenza bootstrap (epoch secondi, var): dopo la
  // registrazione della passkey il token bootstrap NON è più admin
  // normale; funziona solo se questa scadenza è nel futuro entro 1 ora.
  RELAY_ADMIN_EMERGENCY_UNTIL?: string;
  [key: string]: unknown;
}

import {
  ACCESS_TOKEN_TTL_SECONDS, CHALLENGE_TTL_SECONDS, CLIENT_HEADER, CLIENT_VALUE,
  INSTALL_COOKIE_NAME, INSTALL_TOKEN_HEADER, MEDIA_TICKET_PARAM,
  MEDIA_TICKET_TTL_SECONDS, REFRESH_FAMILY_TTL_SECONDS, isYouTubeHost,
  parseRelayLimits, targetAllowed,
  validAliasedOrigin, validAliasedReferer, validAliasedUserAgent,
  validRangeHeader, validUpstreamHeader, type RelayLimits,
} from './contract';
import {
  D1InstallRegistry, REFRESH_GRACE_MS, StorageInstallRegistry,
  handleRegistryRequest, installIdForThumbprint, newInviteCode,
  parsePublicJwk, possessionMessage, publicKeyThumbprint, registryFromStub,
  secretMatches, sha256Hex, signInstallToken, validSigningKid,
  verifyInstallToken, verifyPossession,
  type D1Like, type InstallRecord, type InstallRegistry, type RegistryStorage,
  type SigningKeySet,
} from './installAuth';
import { parseAttestation, verifyAssertion } from './adminAuth';
import { ADMIN_PAGE } from './adminPage';
import { DEFAULT_UPDATE_FEED } from '../../../src/shared/updateFeed';

const CORS_ALLOW_HEADERS = [
  'accept', 'accept-language', 'content-type', 'range', 'if-range',
  CLIENT_HEADER, INSTALL_TOKEN_HEADER, 'x-mh-origin', 'x-mh-referer',
  'x-mh-user-agent', 'x-goog-visitor-id', 'x-youtube-client-name',
  'x-youtube-client-version',
];

function corsHeaders(extra?: HeadersInit): Headers {
  const h = new Headers(extra);
  h.set('access-control-allow-origin', '*');
  h.set('access-control-allow-methods', 'GET, POST, HEAD, OPTIONS');
  h.set('access-control-allow-headers', CORS_ALLOW_HEADERS.join(', '));
  h.set('access-control-max-age', '86400');
  return h;
}

function json(status: number, body: unknown, extra?: HeadersInit): Response {
  const h = corsHeaders(extra);
  h.set('content-type', 'application/json; charset=utf-8');
  h.set('cache-control', 'no-store');
  return new Response(JSON.stringify(body), { status, headers: h });
}

const DIRECT_FORWARD = new Set([
  'accept',
  'accept-language',
  'content-type',
  'range',
  'if-range',
  'if-none-match',
  'if-modified-since',
  'x-user-agent',
  'dnt',
]);

const BLOCKED = new Set([
  'host', 'connection', 'content-length', 'transfer-encoding', 'upgrade',
  'cookie', 'authorization', 'proxy-authorization', 'accept-encoding',
  'cf-connecting-ip', 'cf-ipcountry', 'cf-ray', 'cf-visitor', 'cf-worker',
  'x-forwarded-for', 'x-forwarded-proto', 'x-real-ip', 'origin', 'referer',
  'user-agent', 'sec-fetch-dest', 'sec-fetch-mode', 'sec-fetch-site', 'sec-fetch-user',
  'sec-ch-ua', 'sec-ch-ua-mobile', 'sec-ch-ua-platform',
  CLIENT_HEADER, INSTALL_TOKEN_HEADER, 'x-mh-origin', 'x-mh-referer', 'x-mh-user-agent',
]);

function forwardable(name: string): boolean {
  const n = name.toLowerCase();
  if (BLOCKED.has(n)) return false;
  return DIRECT_FORWARD.has(n) || n.startsWith('x-goog-') || n.startsWith('x-youtube-');
}

// Ritorna gli header upstream, oppure null se il contratto header è violato
// (alias fuori allowlist, range malformato, header Innertube fuori forma):
// il chiamante risponde 400 senza toccare upstream.
function upstreamHeaders(request: Request, target: URL): Headers | null {
  const out = new Headers();
  for (const [name, value] of request.headers.entries()) {
    if (!forwardable(name)) continue;
    if (!validUpstreamHeader(name, value)) return null;
    if (name.toLowerCase() === 'range' && !validRangeHeader(value)) return null;
    out.set(name, value);
  }

  const rawOrigin = request.headers.get('x-mh-origin');
  const rawReferer = request.headers.get('x-mh-referer');
  const rawUa = request.headers.get('x-mh-user-agent');
  const aliasedOrigin = rawOrigin === null ? null : validAliasedOrigin(rawOrigin);
  const aliasedReferer = rawReferer === null ? null : validAliasedReferer(rawReferer);
  const aliasedUa = rawUa === null ? null : validAliasedUserAgent(rawUa);
  if ((rawOrigin !== null && !aliasedOrigin)
    || (rawReferer !== null && !aliasedReferer)
    || (rawUa !== null && !aliasedUa)) return null;

  if (isYouTubeHost(target.hostname)) {
    out.set('origin', aliasedOrigin || 'https://www.youtube.com');
    out.set('referer', aliasedReferer || 'https://www.youtube.com/');
  } else {
    if (aliasedOrigin) out.set('origin', aliasedOrigin);
    if (aliasedReferer) out.set('referer', aliasedReferer);
  }
  const ua = aliasedUa || validAliasedUserAgent(request.headers.get('user-agent'));
  out.set('user-agent', ua || 'Mozilla/5.0');
  return out;
}

function redirectLocation(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

async function fetchUpstream(
  target: URL,
  method: string,
  headers: Headers,
  body: ArrayBuffer | null,
  media: boolean,
): Promise<Response> {
  const init: RequestInit = {
    method,
    headers,
    redirect: 'manual',
    body: method === 'GET' || method === 'HEAD' ? undefined : body ?? undefined,
  };
  let current = target;
  for (let redirects = 0; redirects <= 3; redirects++) {
    const res = await fetch(current, init);
    if (!redirectLocation(res.status) || method === 'POST') return res;
    const loc = res.headers.get('location');
    if (!loc) return res;
    let next: URL;
    try {
      next = new URL(loc, current);
    } catch {
      return res;
    }
    if (!targetAllowed(next.href, media)) {
      await res.body?.cancel().catch(() => {});
      throw new Error('redirect verso host non consentito');
    }
    await res.body?.cancel().catch(() => {});
    current = next;
  }
  throw new Error('troppi redirect upstream');
}

function cleanResponseHeaders(upstream: Headers): Headers {
  const h = new Headers(upstream);
  for (const name of [
    'connection', 'transfer-encoding', 'keep-alive', 'upgrade', 'set-cookie',
    'content-security-policy', 'x-frame-options', 'strict-transport-security',
    'access-control-allow-origin', 'access-control-allow-methods',
    'access-control-allow-headers', 'access-control-expose-headers',
  ]) h.delete(name);
  h.set('access-control-allow-origin', '*');
  h.set('access-control-expose-headers', 'content-type, content-length, content-range, accept-ranges, etag, last-modified, retry-after');
  // Le URL googlevideo sono firmate e personali: niente cache condivisa edge.
  h.set('cache-control', 'no-store');
  return h;
}

type RateOutcome = 'ok' | 'limited' | 'unavailable';

async function rateCheck(env: RelayEnv, key: string, media: boolean): Promise<RateOutcome> {
  const limiter = media ? env.MEDIA_RATE : env.API_RATE;
  if (!limiter) return 'unavailable';
  try {
    return (await limiter.limit({ key })).success ? 'ok' : 'limited';
  } catch {
    return 'unavailable';
  }
}

// --- Budget byte/minuto + banda byte/secondo per IP (in-isolate) --------
// Best-effort dichiarato: un isolate Cloudflare non è un contatore globale
// (isolate multipli/effimeri), quindi questi tetti frenano l'abuso da un
// singolo IP ma non sono una quota contabile. La quota dura resta il
// rate-limit per IP dei binding + i tetti per singola risposta.

interface IpBucket {
  windowStart: number;
  usedInWindow: number;
  tokens: number;
  updatedAt: number;
}

const buckets = new Map<string, IpBucket>();
const BUCKET_WINDOW_MS = 60_000;
// Tetto rigido alla Map in-isolate (review Sasha): con molti IP/installazioni
// attivi le sole entry scadute non bastano a contenerla. Oltre il tetto si
// sfrattano prima le scadute, poi le meno recenti anche se non scadute
// (perdono budget/banda accumulati: degradazione anti-abuso, non correttezza).
const MAX_BUCKETS = 10_000;

function evictBuckets(now: number): void {
  if (buckets.size < MAX_BUCKETS) return;
  for (const [k, v] of buckets) {
    if (now - v.windowStart > BUCKET_WINDOW_MS) buckets.delete(k);
  }
  if (buckets.size < MAX_BUCKETS) return;
  const oldestFirst = [...buckets.entries()]
    .sort((a, b) => a[1].updatedAt - b[1].updatedAt);
  for (const [k] of oldestFirst) {
    if (buckets.size < MAX_BUCKETS) break;
    buckets.delete(k);
  }
}

function bucketFor(key: string, burstBytes: number, now: number): IpBucket {
  let b = buckets.get(key);
  if (!b) {
    evictBuckets(now);
    b = { windowStart: now, usedInWindow: 0, tokens: burstBytes, updatedAt: now };
    buckets.set(key, b);
  }
  if (now - b.windowStart >= BUCKET_WINDOW_MS) {
    b.windowStart = now;
    b.usedInWindow = 0;
  }
  return b;
}

function retryAfterSeconds(b: IpBucket, now: number): number {
  return Math.max(1, Math.ceil((b.windowStart + BUCKET_WINDOW_MS - now) / 1000));
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Stream di risposta con conteggio reale dei byte: taglia (error) appena si
// supera il tetto per-risposta o il budget al minuto, e rallenta al tetto
// di banda (token bucket con burst = 4 secondi di banda). Il client vede
// uno stream troncato: per i casi con Content-Length dichiarato il
// chiamante rifiuta prima con un errore pulito, questo è la rete per gli
// stream senza lunghezza dichiarata o bugiarda.
function limitedResponseBody(
  body: ReadableStream<Uint8Array>,
  opts: { maxBytes: number; bytesPerMinute: number; bytesPerSecond: number; bucketKey: string },
): ReadableStream<Uint8Array> {
  let total = 0;
  const burst = opts.bytesPerSecond > 0 ? opts.bytesPerSecond * 4 : 0;
  const transform = new TransformStream<Uint8Array, Uint8Array>({
    async transform(chunk, controller) {
      total += chunk.byteLength;
      if (total > opts.maxBytes) {
        controller.error(new Error('response_too_large'));
        return;
      }
      const now = Date.now();
      const b = bucketFor(opts.bucketKey, burst, now);
      if (opts.bytesPerMinute > 0 && b.usedInWindow + chunk.byteLength > opts.bytesPerMinute) {
        controller.error(new Error('byte_budget_exceeded'));
        return;
      }
      b.usedInWindow += chunk.byteLength;
      if (opts.bytesPerSecond > 0) {
        // Banda CONDIVISA tra stream concorrenti della stessa chiave
        // (IP o installazione): token bucket con debito. Ogni chunk
        // prenota i suoi byte andando in negativo e aspetta in proporzione
        // al debito accumulato, quindi N stream insieme condividono il
        // tetto aggregato invece di prenderselo ciascuno. Resta un limite
        // in-isolate: isolate diversi non si coordinano.
        const elapsed = Math.max(0, now - b.updatedAt);
        b.tokens = Math.min(burst, b.tokens + (elapsed / 1000) * opts.bytesPerSecond);
        b.updatedAt = now;
        b.tokens -= chunk.byteLength;
        if (b.tokens < 0) {
          const waitMs = (-b.tokens / opts.bytesPerSecond) * 1000;
          if (waitMs > 60_000) {
            controller.error(new Error('bandwidth_queue_exceeded'));
            return;
          }
          // Il tetto di banda rallenta, non taglia: l'audio resta
          // riproducibile, un download abusivo diventa lento.
          await delay(waitMs);
        }
      }
      controller.enqueue(chunk);
    },
  });
  return body.pipeThrough(transform);
}

// Lettura del body di richiesta a chunk con cap reale: il Content-Length
// dichiarato è solo un pre-check, qui contano i byte effettivi (chunked
// incluso). Il cap è piccolo (default 2 MiB, JSON Innertube), quindi
// bufferizzare fino al cap è accettabile e dà un 413 pulito pre-upstream.
async function readBodyLimited(
  request: Request,
  maxBytes: number,
): Promise<{ body: ArrayBuffer | null; tooLarge: boolean }> {
  if (!request.body) return { body: null, tooLarge: false };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return { body: null, tooLarge: true };
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return { body: merged.buffer, tooLarge: false };
}

// Redirect "branded" per i download pubblici condivisi dall'app. I byte NON
// passano dal Worker: è un 302 verso GitHub Releases, quindi costo zero.
// L'installer Windows ha la versione nel nome file (OPLAY-Setup-X.Y.Z.exe) e
// l'URL diretto cambierebbe a ogni release: si risolve latest.yml lato server
// (cache 10 min in memoria) e si rimanda all'asset corrente. Se GitHub non
// risponde si ripiega sulla pagina release, che resta sempre valida.
const RELEASES_PAGE = 'https://github.com/musalova/oplay/releases/latest';
let exeCache: { url: string; at: number } | null = null;

function redirect(target: string): Response {
  return new Response(null, {
    status: 302,
    headers: { location: target, 'cache-control': 'no-store' },
  });
}

async function windowsInstallerUrl(): Promise<string> {
  if (exeCache && Date.now() - exeCache.at < 10 * 60_000) return exeCache.url;
  try {
    const res = await fetch(`${DEFAULT_UPDATE_FEED}/latest.yml`, {
      headers: { 'user-agent': 'oplay-relay', accept: 'text/plain' },
    });
    if (!res.ok) throw new Error(`latest.yml ${res.status}`);
    const yml = await res.text();
    const file = /^path:\s*(\S+)\s*$/m.exec(yml)?.[1];
    if (!file || !/^OPLAY-Setup-[\d.]+\.exe$/.test(file)) throw new Error('path non trovato in latest.yml');
    const url = `${DEFAULT_UPDATE_FEED}/${encodeURIComponent(file)}`;
    exeCache = { url, at: Date.now() };
    return url;
  } catch {
    return RELEASES_PAGE;
  }
}

async function downloadRedirect(pathname: string, request: Request): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return json(405, { error: 'method_not_allowed' });
  if (pathname === '/dl/android') return redirect(`${DEFAULT_UPDATE_FEED}/OPLAY-Android.apk`);
  if (pathname === '/dl/windows') return redirect(await windowsInstallerUrl());
  return json(404, { error: 'not_found' });
}

function preflight(request: Request): Response {
  const h = corsHeaders();
  // youtubei.js usa molteplici x-goog/x-youtube a seconda del client:
  // riflettiamo solo i nomi che il contratto inoltra davvero (allowlist
  // header), non una lista arbitraria richiesta dal browser.
  const requested = request.headers.get('access-control-request-headers');
  if (requested) {
    const allowed = requested
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((n) => CORS_ALLOW_HEADERS.includes(n)
        // Forma e lunghezza validate, non solo prefisso (review Sasha):
        // un nome riflesso nel preflight deve essere un header Innertube
        // plausibile, non una stringa arbitraria lunga o con separatori.
        || /^x-(?:goog|youtube)-[a-z0-9-]{1,64}$/.test(n));
    if (allowed.length) h.set('access-control-allow-headers', allowed.join(', '));
  }
  return new Response(null, { status: 204, headers: h });
}

// --- Identità per installazione: provisioning, rinnovo, rotazione, revoca --
// Vedi installAuth.ts per il modello. Endpoint:
//   POST /install/challenge   challenge firmata monouso (anti-replay)
//   POST /install/register    prima registrazione chiave pubblica (+ invito)
//   POST /install/token       rinnovo access token con prova di possesso
//   POST /install/rotate      nuova chiave, firmata da vecchia e nuova
//   POST /install/revoke      auto-revoca firmata
//   POST /install/media-ticket ticket breve legato alla risorsa media
//   GET  /admin                pagina admin standalone (passkey)
//   POST /install/admin/passkey/* registrazione/login passkey operatore
//   POST /install/admin/invite codice invito monouso (operatore)
//   POST /install/admin/revoke revoca operatore
//   POST /install/admin/audit  ultimi eventi audit
// Nessun segreto client viaggia o viene loggato: firme, chiavi pubbliche e
// token brevi firmati. Il device token del pairing PC NON viene mai usato
// qui: è una credenziale LAN e non deve uscire verso Cloudflare.

interface InstallDeps {
  registry: InstallRegistry | null;
  signingKeys: SigningKeySet | null;
}

function installDeps(env: RelayEnv): InstallDeps {
  // Chiave corrente + precedente in overlap (kid obbligatorio su ogni
  // token nuovo). Configurazione incoerente (previous senza kid, kid
  // uguali/malformati, segreto corto) = niente firma, mai fail-open.
  let signingKeys: SigningKeySet | null = null;
  const currentSecret = typeof env.RELAY_TOKEN_SIGNING_KEY === 'string'
    ? env.RELAY_TOKEN_SIGNING_KEY : '';
  const currentKid = env.RELAY_TOKEN_SIGNING_KID === undefined
    ? 'k1' : env.RELAY_TOKEN_SIGNING_KID;
  const previousSecret = typeof env.RELAY_TOKEN_SIGNING_KEY_PREVIOUS === 'string'
    ? env.RELAY_TOKEN_SIGNING_KEY_PREVIOUS : '';
  const previousKid = env.RELAY_TOKEN_SIGNING_KID_PREVIOUS;
  if (currentSecret.length >= 32 && validSigningKid(currentKid)) {
    if (!previousSecret && previousKid === undefined) {
      signingKeys = { current: { kid: currentKid, secret: currentSecret } };
    } else if (previousSecret.length >= 32 && validSigningKid(previousKid)
      && previousKid !== currentKid && previousSecret !== currentSecret) {
      signingKeys = {
        current: { kid: currentKid, secret: currentSecret },
        previous: { kid: previousKid, secret: previousSecret },
      };
    }
  }
  let registry: InstallRegistry | null = null;
  try {
    if (env.INSTALL_DB) registry = new D1InstallRegistry(env.INSTALL_DB);
    else if (env.INSTALL_REGISTRY) {
      registry = registryFromStub(env.INSTALL_REGISTRY.get(env.INSTALL_REGISTRY.idFromName('registry')));
    }
  } catch {
    registry = null;
  }
  return { registry, signingKeys };
}

async function readJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  const read = await readBodyLimited(request, 16 * 1024);
  if (read.tooLarge || !read.body) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(read.body)) as unknown;
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function accessCookie(token: string, request: Request, url: URL): string | null {
  // Cookie solo same-origin: è il percorso PWA iPhone/web servita dal relay
  // stesso. Cross-origin il browser lo bloccherebbe come third-party e il
  // client usa il ticket media breve; impostarlo comunque creerebbe solo
  // un falso senso di copertura.
  const origin = request.headers.get('origin');
  if (!origin) return null;
  try {
    if (new URL(origin).origin !== url.origin) return null;
  } catch {
    return null;
  }
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  return `${INSTALL_COOKIE_NAME}=${token}; Path=/media; HttpOnly; SameSite=Strict; Max-Age=${ACCESS_TOKEN_TTL_SECONDS}${secure}`;
}

async function issueTokens(
  deps: InstallDeps,
  record: InstallRecord,
  request: Request,
  url: URL,
  status = 200,
  options: { reuseRefresh?: boolean; clearRefreshGrace?: boolean } = {},
): Promise<Response> {
  const now = Math.floor(Date.now() / 1000);
  const nowMs = Date.now();
  if (!record.refreshFamilyId || !record.refreshFamilyCreatedAt
    || record.refreshFamilyCreatedAt + REFRESH_FAMILY_TTL_SECONDS * 1000 <= nowMs) {
    record.refreshFamilyId = `fam_${crypto.randomUUID()}`;
    record.refreshFamilyCreatedAt = nowMs;
    record.refreshCounter = 0;
    record.refreshJti = undefined;
    record.refreshJtiHash = undefined;
    record.previousRefreshJtiHash = undefined;
    record.previousRefreshGraceUntil = undefined;
    options = { ...options, reuseRefresh: false };
  }
  const familyExp = Math.floor(record.refreshFamilyCreatedAt / 1000)
    + REFRESH_FAMILY_TTL_SECONDS;
  let refreshJti: string;
  let refreshIat: number;
  if (options.reuseRefresh && record.refreshJti && record.refreshIssuedAt) {
    // Retry con refresh precedente entro la grace (risposta persa):
    // riemetti lo STESSO refresh corrente, nessuna rotazione ulteriore,
    // così retry ripetuti restano idempotenti e il client che aveva
    // ricevuto la risposta originale non viene revocato.
    refreshJti = record.refreshJti;
    refreshIat = record.refreshIssuedAt;
  } else {
    // Rotazione: il refresh uscente resta accettato per la sola finestra
    // di grace breve e solo con prova di possesso (vedi /install/token);
    // oltre quella finestra il riuso è rilevamento furto.
    if (record.refreshJtiHash && !options.clearRefreshGrace) {
      record.previousRefreshJtiHash = record.refreshJtiHash;
      record.previousRefreshGraceUntil = nowMs + REFRESH_GRACE_MS;
    } else {
      record.previousRefreshJtiHash = undefined;
      record.previousRefreshGraceUntil = undefined;
    }
    record.refreshCounter = (record.refreshCounter ?? 0) + 1;
    refreshJti = crypto.randomUUID();
    refreshIat = now;
    record.refreshJti = refreshJti;
    record.refreshIssuedAt = now;
    record.refreshJtiHash = await sha256Hex(refreshJti);
  }
  record.lastSeenAt = nowMs;
  await deps.registry!.putInstall(record);
  const [token, refreshToken] = await Promise.all([
    signInstallToken(deps.signingKeys!, {
      typ: 'access', sub: record.id, gen: record.generation,
      iat: now, exp: now + ACCESS_TOKEN_TTL_SECONDS,
    }),
    signInstallToken(deps.signingKeys!, {
      typ: 'refresh', sub: record.id, gen: record.generation,
      iat: refreshIat, exp: familyExp, jti: refreshJti,
      fam: record.refreshFamilyId, ctr: record.refreshCounter,
    }),
  ]);
  const cookie = accessCookie(token, request, url);
  return json(status, {
    installId: record.id,
    generation: record.generation,
    accessToken: token,
    expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    refreshToken,
    refreshExpiresIn: Math.max(0, familyExp - now),
  }, cookie ? { 'set-cookie': cookie } : undefined);
}

async function verifyChallenge(
  deps: InstallDeps,
  challengeToken: unknown,
  purpose: string,
  expectedSub?: string,
): Promise<boolean> {
  if (!deps.registry || typeof challengeToken !== 'string') return false;
  const payload = await verifyInstallToken(
    deps.signingKeys!, challengeToken, 'challenge', Math.floor(Date.now() / 1000),
  );
  if (!payload || payload.purpose !== purpose) return false;
  if (expectedSub !== undefined && payload.sub !== expectedSub) return false;
  return deps.registry.consumeNonce(payload.jti, payload.exp * 1000, Date.now());
}

async function handleInstall(
  request: Request,
  env: RelayEnv,
  url: URL,
  limits: RelayLimits,
): Promise<Response> {
  if (request.method === 'OPTIONS') return preflight(request);
  if (request.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  const markerOk = request.headers.get(CLIENT_HEADER) === CLIENT_VALUE;
  if (!markerOk && !url.pathname.startsWith('/install/admin/')) {
    return json(403, { error: 'client_required' });
  }
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const rate = await rateCheck(env, `install:${ip}`, false);
  if (rate === 'limited') return json(429, { error: 'rate_limited' }, { 'retry-after': '60' });
  if (rate === 'unavailable' && limits.failClosed) {
    return json(503, { error: 'rate_limiter_unavailable' }, { 'retry-after': '60' });
  }
  const deps = installDeps(env);
  // Provisioning/rinnovo senza registro o chiave di firma: mai fail-open.
  // (Il proxy con enforcement spento resta compatibile: vedi handle().)
  if (!deps.registry || !deps.signingKeys) {
    return json(503, { error: 'install_auth_unavailable' });
  }
  const registry = deps.registry;
  const body = await readJsonBody(request);
  if (!body) return json(400, { error: 'bad_request' });
  const nowMs = Date.now();
  const now = Math.floor(nowMs / 1000);

  try {
    if (url.pathname === '/install/challenge') {
      const purpose = typeof body.purpose === 'string' ? body.purpose : '';
      if (!['register', 'refresh', 'rotate', 'revoke'].includes(purpose)) {
        return json(400, { error: 'bad_purpose' });
      }
      const installId = typeof body.installId === 'string' ? body.installId.slice(0, 80) : '';
      const challenge = await signInstallToken(deps.signingKeys!, {
        typ: 'challenge', sub: installId, gen: 0, purpose,
        iat: now, exp: now + CHALLENGE_TTL_SECONDS,
      });
      return json(200, { challenge, expiresIn: CHALLENGE_TTL_SECONDS });
    }

    if (url.pathname === '/install/register') {
      if (limits.enrollmentMode === 'closed') {
        return json(403, { error: 'enrollment_closed' });
      }
      const publicJwk = parsePublicJwk(body.publicKey);
      if (!publicJwk) return json(400, { error: 'bad_public_key' });
      const thumbprint = await publicKeyThumbprint(publicJwk);
      const challenge = typeof body.challenge === 'string' ? body.challenge : '';
      const signature = typeof body.signature === 'string' ? body.signature : '';
      if (!await verifyChallenge(deps, challenge, 'register', '')) {
        return json(401, { error: 'challenge_invalid' });
      }
      if (!await verifyPossession(
        publicJwk, possessionMessage('register', challenge, thumbprint), signature,
      )) return json(401, { error: 'possession_invalid' });

      const existing = await registry.getInstallByThumbprint(thumbprint);
      if (existing && existing.thumbprint === thumbprint) {
        // Idempotente per la stessa chiave (retry/reinstall con stessa
        // identità): revocata resta revocata, nessuna ri-registrazione
        // silenziosa che annulli una revoca.
        if (existing.status !== 'active') return json(403, { error: 'install_revoked' });
        const familyAlive = !!existing.refreshFamilyCreatedAt
          && existing.refreshFamilyCreatedAt + REFRESH_FAMILY_TTL_SECONDS * 1000 > nowMs;
        if (!familyAlive && limits.enrollmentMode === 'invite') {
          const code = typeof body.inviteCode === 'string' ? body.inviteCode : '';
          if (!code) return json(403, { error: 'invite_required' });
          const consumed = await registry.consumeInvite(
            await sha256Hex(code), existing.id, nowMs,
          );
          if (!consumed) return json(403, { error: 'invite_invalid' });
          existing.refreshFamilyId = undefined;
          existing.refreshFamilyCreatedAt = undefined;
          await registry.audit({
            at: nowMs, type: 'invite_redeemed', installId: existing.id, outcome: 'ok',
          });
        }
        return issueTokens(deps, existing, request, url);
      }
      const record: InstallRecord = {
        id: await installIdForThumbprint(thumbprint),
        publicJwk,
        thumbprint,
        generation: 1,
        status: 'active',
        enrollment: limits.enrollmentMode === 'invite' ? 'invite' : 'open',
        label: typeof body.label === 'string' ? body.label.slice(0, 60) : '',
        createdAt: nowMs,
        lastSeenAt: nowMs,
      };
      if (limits.enrollmentMode === 'invite') {
        const code = typeof body.inviteCode === 'string' ? body.inviteCode : '';
        if (!code) return json(403, { error: 'invite_required' });
        const consumed = await registry.consumeInvite(await sha256Hex(code), record.id, nowMs);
        if (!consumed) return json(403, { error: 'invite_invalid' });
      }
      await registry.putInstall(record);
      await registry.audit({
        at: nowMs,
        type: limits.enrollmentMode === 'invite' ? 'invite_redeemed' : 'register',
        installId: record.id, outcome: 'ok',
      });
      return issueTokens(deps, record, request, url, 201);
    }

    if (url.pathname === '/install/token' || url.pathname === '/install/revoke') {
      const purpose = url.pathname.endsWith('/token') ? 'refresh' : 'revoke';
      const installId = typeof body.installId === 'string' ? body.installId : '';
      const record = installId ? await registry.getInstall(installId) : null;
      if (!record) return json(401, { error: 'install_unknown' });
      if (record.status !== 'active') return json(403, { error: 'install_revoked' });
      const challenge = typeof body.challenge === 'string' ? body.challenge : '';
      const signature = typeof body.signature === 'string' ? body.signature : '';
      if (!await verifyChallenge(deps, challenge, purpose, record.id)) {
        return json(401, { error: 'challenge_invalid' });
      }
      if (!await verifyPossession(
        record.publicJwk, possessionMessage(purpose, challenge, record.id), signature,
      )) return json(401, { error: 'possession_invalid' });
      if (purpose === 'revoke') {
        record.status = 'revoked';
        record.revokedAt = nowMs;
        await registry.putInstall(record);
        await registry.audit({ at: nowMs, type: 'revoke', installId: record.id, outcome: 'ok' });
        return json(200, { revoked: true, installId: record.id });
      }
      // Rinnovo: access nuovo solo con refresh corrente della famiglia +
      // prova di possesso. Refresh già ruotato riusato = possibile furto:
      // revoca l'intera famiglia/installazione.
      const refreshToken = typeof body.refreshToken === 'string' ? body.refreshToken : '';
      const refreshPayload = await verifyInstallToken(deps.signingKeys!, refreshToken, 'refresh', now);
      if (!refreshPayload || refreshPayload.sub !== record.id
        || refreshPayload.gen !== record.generation
        || refreshPayload.fam !== record.refreshFamilyId) {
        return json(401, { error: 'refresh_invalid' });
      }
      const presentedHash = await sha256Hex(refreshPayload.jti);
      if (presentedHash !== record.refreshJtiHash) {
        // Grace breve e idempotente: refresh immediatamente precedente,
        // entro la finestra, con prova di possesso già verificata sopra =
        // quasi certamente risposta persa, non furto. Riemetti lo stesso
        // refresh corrente senza ruotare e senza revocare. Oltre la
        // finestra, o refresh più vecchio del precedente: riuso = furto.
        const inGrace = presentedHash === record.previousRefreshJtiHash
          && !!record.previousRefreshGraceUntil
          && nowMs <= record.previousRefreshGraceUntil
          && !!record.refreshJti;
        if (!inGrace) {
          record.status = 'revoked';
          record.revokedAt = nowMs;
          await registry.putInstall(record);
          await registry.audit({
            at: nowMs, type: 'refresh_reuse', installId: record.id, outcome: 'denied',
          });
          return json(403, { error: 'refresh_reuse_detected' });
        }
        await registry.audit({ at: nowMs, type: 'refresh', installId: record.id, outcome: 'ok' });
        return issueTokens(deps, record, request, url, 200, { reuseRefresh: true });
      }
      await registry.audit({ at: nowMs, type: 'refresh', installId: record.id, outcome: 'ok' });
      return issueTokens(deps, record, request, url);
    }

    if (url.pathname === '/install/rotate') {
      const installId = typeof body.installId === 'string' ? body.installId : '';
      const record = installId ? await registry.getInstall(installId) : null;
      if (!record) return json(401, { error: 'install_unknown' });
      if (record.status !== 'active') return json(403, { error: 'install_revoked' });
      const newJwk = parsePublicJwk(body.newPublicKey);
      if (!newJwk) return json(400, { error: 'bad_public_key' });
      const newThumbprint = await publicKeyThumbprint(newJwk);
      const clash = await registry.getInstallByThumbprint(newThumbprint);
      if (clash && clash.id !== record.id && clash.thumbprint === newThumbprint) {
        return json(409, { error: 'key_in_use' });
      }
      const challenge = typeof body.challenge === 'string' ? body.challenge : '';
      const signature = typeof body.signature === 'string' ? body.signature : '';
      const newSignature = typeof body.newSignature === 'string' ? body.newSignature : '';
      if (!await verifyChallenge(deps, challenge, 'rotate', record.id)) {
        return json(401, { error: 'challenge_invalid' });
      }
      // Vecchia chiave autorizza la nuova; nuova chiave prova di esistere.
      if (!await verifyPossession(
        record.publicJwk, possessionMessage('rotate', challenge, newThumbprint), signature,
      )) return json(401, { error: 'possession_invalid' });
      if (!await verifyPossession(
        newJwk, possessionMessage('rotate-new', challenge, record.id), newSignature,
      )) return json(401, { error: 'possession_invalid' });
      const oldThumbprint = record.thumbprint;
      record.publicJwk = newJwk;
      record.thumbprint = newThumbprint;
      record.generation += 1;
      record.lastSeenAt = nowMs;
      await registry.putInstall(record);
      if (oldThumbprint !== newThumbprint) await registry.deleteThumbprint(oldThumbprint);
      await registry.audit({ at: nowMs, type: 'rotate', installId: record.id, outcome: 'ok' });
      return issueTokens(deps, record, request, url, 200, { clearRefreshGrace: true });
    }

    if (url.pathname === '/install/media-ticket') {
      const auth = await verifyAccessToken(request, env, url, false);
      if (!auth.ok) return auth.response;
      const target = typeof body.target === 'string' ? body.target : '';
      if (!target || !targetAllowed(target, true)) {
        return json(400, { error: 'target_not_allowed' });
      }
      const ticket = await signInstallToken(deps.signingKeys!, {
        typ: 'media', sub: auth.installId, gen: auth.generation,
        iat: now, exp: now + MEDIA_TICKET_TTL_SECONDS,
        res: await sha256Hex(target),
      });
      return json(200, { ticket, expiresIn: MEDIA_TICKET_TTL_SECONDS });
    }

    if (url.pathname.startsWith('/install/admin/')) {
      // Autenticazione operatore: sessione passkey (token firmato 15 min)
      // oppure token bootstrap (wrangler secret) per prima registrazione
      // passkey ed emergenza. Senza nessuno dei due: 401, mai fail-open.
      const adminSecret = typeof env.RELAY_ADMIN_TOKEN === 'string' ? env.RELAY_ADMIN_TOKEN : '';
      const authHeader = request.headers.get('authorization') || '';
      const provided = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
      const bootstrapMatches = adminSecret.length >= 32
        && secretMatches(provided, adminSecret);
      // Bootstrap sempre valido = anti-pattern (review Sasha): prima della
      // passkey è l'unica credenziale operatore; dopo la registrazione
      // smette di essere admin normale (inviti/revoche/audit/sostituzione
      // passkey) e funziona solo in una finestra di emergenza esplicita e
      // temporanea impostata dall'operatore (scadenza entro 1 ora, poi
      // va rimossa: una scadenza lontana non apre niente finché non
      // entra nell'ultima ora, e ogni uso è auditato).
      const passkeyRegistered = !!(await registry.getAdminCredential());
      const emergencyUntil = typeof env.RELAY_ADMIN_EMERGENCY_UNTIL === 'string'
        && /^\d+$/.test(env.RELAY_ADMIN_EMERGENCY_UNTIL.trim())
        ? Number(env.RELAY_ADMIN_EMERGENCY_UNTIL.trim()) : 0;
      const emergencyActive = emergencyUntil > now && emergencyUntil <= now + 3600;
      const bootstrapOk = bootstrapMatches && (!passkeyRegistered || emergencyActive);
      const bootstrapEmergencyUse = bootstrapOk && passkeyRegistered;
      let sessionOk = false;
      if (provided && !bootstrapMatches) {
        const payload = await verifyInstallToken(deps.signingKeys!, provided, 'admin', now);
        sessionOk = !!payload && payload.sub === 'admin';
      }
      const ceremony = {
        challengeToken: typeof body.challenge === 'string' ? body.challenge : '',
        origin: url.origin,
        rpId: url.hostname,
      };
      if (url.pathname === '/install/admin/passkey/auth-options') {
        const cred = await registry.getAdminCredential();
        if (!cred) return json(404, { error: 'passkey_not_registered' });
        const challenge = await signInstallToken(deps.signingKeys!, {
          typ: 'challenge', sub: 'admin', gen: 0, purpose: 'admin-auth',
          iat: now, exp: now + 300,
        });
        return json(200, { challenge, credentialId: cred.credentialId });
      }
      if (url.pathname === '/install/admin/passkey/auth') {
        const cred = await registry.getAdminCredential();
        if (!cred) return json(404, { error: 'passkey_not_registered' });
        if (!await verifyChallenge(deps, ceremony.challengeToken, 'admin-auth', 'admin')) {
          return json(401, { error: 'challenge_invalid' });
        }
        const signCount = await verifyAssertion(
          cred,
          typeof body.authenticatorData === 'string' ? body.authenticatorData : '',
          typeof body.clientDataJSON === 'string' ? body.clientDataJSON : '',
          typeof body.signature === 'string' ? body.signature : '',
          ceremony,
        );
        if (signCount === null) return json(401, { error: 'passkey_invalid' });
        cred.signCount = signCount;
        await registry.putAdminCredential(cred);
        const adminToken = await signInstallToken(deps.signingKeys!, {
          typ: 'admin', sub: 'admin', gen: 0, iat: now, exp: now + 900,
        });
        return json(200, { adminToken, expiresIn: 900 });
      }
      if (!bootstrapOk && !sessionOk) {
        return json(401, {
          error: bootstrapMatches && passkeyRegistered
            ? 'bootstrap_disabled' : 'admin_required',
        });
      }
      if (bootstrapEmergencyUse) {
        await registry.audit({ at: nowMs, type: 'admin_emergency', outcome: 'ok' });
      }
      if (url.pathname === '/install/admin/passkey/register-options') {
        const challenge = await signInstallToken(deps.signingKeys!, {
          typ: 'challenge', sub: 'admin', gen: 0, purpose: 'admin-register',
          iat: now, exp: now + 300,
        });
        return json(200, {
          challenge,
          rp: { id: url.hostname, name: 'oplay relay' },
          user: {
            id: await sha256Hex(`oplay-relay-admin:${url.hostname}`).then(
              (h) => h.slice(0, 32),
            ),
            name: 'operatore', displayName: 'Operatore oplay',
          },
        });
      }
      if (url.pathname === '/install/admin/passkey/register') {
        if (!await verifyChallenge(deps, ceremony.challengeToken, 'admin-register', 'admin')) {
          return json(401, { error: 'challenge_invalid' });
        }
        const parsed = await parseAttestation(
          typeof body.attestationObject === 'string' ? body.attestationObject : '',
          typeof body.clientDataJSON === 'string' ? body.clientDataJSON : '',
          ceremony,
        );
        if (!parsed) return json(400, { error: 'passkey_invalid' });
        await registry.putAdminCredential({ ...parsed, createdAt: nowMs });
        await registry.audit({ at: nowMs, type: 'admin_passkey', outcome: 'ok' });
        return json(201, { registered: true });
      }
      if (url.pathname.endsWith('/audit')) {
        const limit = typeof body.limit === 'number' ? body.limit : 100;
        return json(200, { events: await registry.listAudit(limit) });
      }
      if (url.pathname.endsWith('/invite')) {
        // QR di persona: 15 minuti. Link remoto: 24 ore. Tetti non
        // allargabili dal chiamante oltre il tipo dichiarato.
        const kind = body.kind === 'qr' ? 'qr' : 'link';
        const cap = kind === 'qr' ? 15 : 24 * 60;
        const ttlMinutes = typeof body.ttlMinutes === 'number'
          ? Math.min(cap, Math.max(5, Math.floor(body.ttlMinutes))) : cap;
        const code = newInviteCode();
        await registry.createInvite({
          codeHash: await sha256Hex(code),
          expiresAt: nowMs + ttlMinutes * 60_000,
        });
        await registry.audit({ at: nowMs, type: 'invite_created', outcome: 'ok' });
        // Il codice in chiaro esiste solo in questa risposta all'operatore.
        return json(201, { inviteCode: code, kind, expiresInMinutes: ttlMinutes });
      }
      if (!url.pathname.endsWith('/revoke')) return json(404, { error: 'not_found' });
      const installId = typeof body.installId === 'string' ? body.installId : '';
      const record = installId ? await registry.getInstall(installId) : null;
      if (!record) return json(404, { error: 'install_unknown' });
      record.status = 'revoked';
      record.revokedAt = nowMs;
      await registry.putInstall(record);
      await registry.audit({
        at: nowMs, type: 'admin_revoke', installId: record.id, outcome: 'ok',
      });
      return json(200, { revoked: true, installId: record.id });
    }

    return json(404, { error: 'not_found' });
  } catch {
    return json(503, { error: 'install_auth_unavailable' });
  }
}

type AccessOutcome =
  | { ok: true; installId: string; generation: number }
  | { ok: false; response: Response };

// Verifica access token (header, cookie media o ticket): firma stateless +
// controllo revoca/generazione con cache in-isolate. Cache fresca 60s
// (revoca effettiva ~60s); registro giù: si usa la cache fino a 5 minuti,
// oltre fail-closed 503. Senza registro configurato il token non è
// verificabile: 503 (in dual-mode con enforcement spento il chiamante
// prosegue anonimo rate-limitato, mai fidandosi del token).
const REVOCATION_CACHE_TTL_MS = 60_000;
const REVOCATION_CACHE_MAX_AGE_MS = 5 * 60_000;
const revocationCache = new Map<string, {
  status: string; generation: number; checkedAt: number;
}>();

async function revocationOk(
  deps: InstallDeps, installId: string, generation: number,
): Promise<'ok' | 'revoked' | 'unavailable'> {
  const nowMs = Date.now();
  const cached = revocationCache.get(installId);
  if (cached && nowMs - cached.checkedAt <= REVOCATION_CACHE_TTL_MS) {
    return cached.status === 'active' && cached.generation === generation
      ? 'ok' : 'revoked';
  }
  if (!deps.registry) {
    return cached && nowMs - cached.checkedAt <= REVOCATION_CACHE_MAX_AGE_MS
      && cached.status === 'active' && cached.generation === generation
      ? 'ok' : 'unavailable';
  }
  try {
    const record = await deps.registry.getInstall(installId);
    if (!record) return 'revoked';
    if (revocationCache.size >= 10_000) {
      const oldest = [...revocationCache.entries()]
        .sort((a, b) => a[1].checkedAt - b[1].checkedAt)[0];
      if (oldest) revocationCache.delete(oldest[0]);
    }
    revocationCache.set(installId, {
      status: record.status, generation: record.generation, checkedAt: nowMs,
    });
    return record.status === 'active' && record.generation === generation
      ? 'ok' : 'revoked';
  } catch {
    return cached && nowMs - cached.checkedAt <= REVOCATION_CACHE_MAX_AGE_MS
      && cached.status === 'active' && cached.generation === generation
      ? 'ok' : 'unavailable';
  }
}

async function checkedOutcome(
  deps: InstallDeps, installId: string, generation: number,
): Promise<AccessOutcome> {
  const state = await revocationOk(deps, installId, generation);
  if (state === 'ok') return { ok: true, installId, generation };
  if (state === 'revoked') {
    return { ok: false, response: json(403, { error: 'install_revoked' }) };
  }
  return { ok: false, response: json(503, { error: 'install_auth_unavailable' }) };
}
async function verifyAccessToken(
  request: Request,
  env: RelayEnv,
  url: URL,
  media: boolean,
): Promise<AccessOutcome> {
  const deps = installDeps(env);
  if (!deps.signingKeys) {
    return { ok: false, response: json(503, { error: 'install_auth_unavailable' }) };
  }
  const now = Math.floor(Date.now() / 1000);
  const headerToken = request.headers.get(INSTALL_TOKEN_HEADER);
  if (headerToken) {
    const payload = await verifyInstallToken(deps.signingKeys!, headerToken, 'access', now);
    if (payload) return checkedOutcome(deps, payload.sub, payload.gen);
    return { ok: false, response: json(401, { error: 'install_token_invalid' }) };
  }
  if (media) {
    const ticket = url.searchParams.get(MEDIA_TICKET_PARAM);
    if (ticket) {
      const payload = await verifyInstallToken(deps.signingKeys!, ticket, 'media', now);
      const target = url.searchParams.get('url') || '';
      if (payload && payload.res === await sha256Hex(target)) {
        return checkedOutcome(deps, payload.sub, payload.gen);
      }
      return { ok: false, response: json(401, { error: 'media_ticket_invalid' }) };
    }
    const cookie = request.headers.get('cookie') || '';
    const match = new RegExp(`(?:^|;\\s*)${INSTALL_COOKIE_NAME}=([^;]+)`).exec(cookie);
    if (match) {
      const payload = await verifyInstallToken(
        deps.signingKeys!, decodeURIComponent(match[1]), 'access', now,
      );
      if (payload) return checkedOutcome(deps, payload.sub, payload.gen);
      return { ok: false, response: json(401, { error: 'install_token_invalid' }) };
    }
  }
  return { ok: false, response: json(401, { error: 'install_token_required' }) };
}

// Durable Object registro: un'istanza globale, solo operazioni di identità.
export class RelayInstallRegistry {
  private readonly registry: InstallRegistry;

  constructor(ctx: { storage: RegistryStorage }) {
    this.registry = new StorageInstallRegistry(ctx.storage);
  }

  fetch(request: Request): Promise<Response> {
    return handleRegistryRequest(this.registry, request);
  }
}

async function handle(request: Request, env: RelayEnv): Promise<Response> {
  const url = new URL(request.url);
  const vars: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === 'string') vars[k] = v;
  }
  const { limits, errors: configErrors } = parseRelayLimits(vars);

  if (url.pathname === '/health') {
    const deps = installDeps(env);
    return json(200, {
      ok: true,
      service: 'oplay-relay',
      failClosed: limits.failClosed,
      requireInstallToken: limits.requireInstallToken,
      enrollmentMode: limits.enrollmentMode,
      installAuthReady: !!deps.registry && !!deps.signingKeys,
      signingKid: deps.signingKeys?.current.kid ?? null,
      previousSigningKidConfigured: !!deps.signingKeys?.previous,
      registryKind: env.INSTALL_DB ? 'd1' : env.INSTALL_REGISTRY ? 'durable-object' : 'none',
      configOk: configErrors.length === 0,
    });
  }
  if (url.pathname === '/admin') {
    if (request.method !== 'GET') return json(405, { error: 'method_not_allowed' });
    return new Response(ADMIN_PAGE, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'content-security-policy':
          "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
      },
    });
  }
  if (url.pathname.startsWith('/install/')) {
    if (configErrors.length && limits.failClosed) {
      return json(503, { error: 'relay_misconfigured' });
    }
    return handleInstall(request, env, url, limits);
  }
  if (url.pathname === '/dl/android' || url.pathname === '/dl/windows') {
    return downloadRedirect(url.pathname, request);
  }
  const media = url.pathname === '/media';
  if (!media && url.pathname !== '/proxy') return json(404, { error: 'not_found' });

  if (request.method === 'OPTIONS') return preflight(request);
  if (media ? request.method !== 'GET' && request.method !== 'HEAD'
    : !['GET', 'POST', 'HEAD'].includes(request.method)) {
    return json(405, { error: 'method_not_allowed' });
  }

  // Configurazione invalida: fail-closed (503) salvo RELAY_FAIL_CLOSED=false
  // esplicito, nel qual caso valgono i default per i campi invalidi.
  if (configErrors.length && limits.failClosed) {
    return json(503, { error: 'relay_misconfigured' });
  }

  // L'<audio> non può impostare header custom: il canale media accetta il
  // marker anche in query. Non è un segreto (il client è pubblico); serve a
  // filtrare l'uso casuale, mentre quota/allowlist fanno il lavoro vero.
  const markerOk = request.headers.get(CLIENT_HEADER) === CLIENT_VALUE
    || (media && url.searchParams.get('client') === CLIENT_VALUE);
  if (!markerOk) {
    return json(403, { error: 'client_required' });
  }

  // Token per installazione vero: access token firmato breve (header, o
  // cookie HttpOnly/ticket risorsa sul canale media). Enforcement separato
  // dal provisioning: spento = client vecchi e nuovi senza token passano
  // (rollout), ma un token presente viene comunque verificato e usato come
  // chiave di quota; acceso senza chiave di firma = 503, mai fail-open.
  let installId = '';
  const hasCredential = !!request.headers.get(INSTALL_TOKEN_HEADER)
    || (media && (!!url.searchParams.get(MEDIA_TICKET_PARAM)
      || (request.headers.get('cookie') || '').includes(`${INSTALL_COOKIE_NAME}=`)));
  if (limits.requireInstallToken || hasCredential) {
    const auth = await verifyAccessToken(request, env, url, media);
    if (!auth.ok) {
      if (limits.requireInstallToken) return auth.response;
      // Enforcement spento e credenziale scaduta/invalida: si prosegue da
      // anonimi rate-limitati per IP invece di rompere il rollout; il
      // client rinnova al prossimo giro. Mai fidarsi di un token invalido.
    } else {
      installId = auth.installId;
    }
  }

  const rawTarget = url.searchParams.get('url') || '';
  if (!rawTarget || !targetAllowed(rawTarget, media)) {
    return json(400, { error: 'target_not_allowed' });
  }
  const target = new URL(rawTarget);

  const headers = upstreamHeaders(request, target);
  if (!headers) return json(400, { error: 'header_contract_violation' });

  const declaredLen = request.headers.get('content-length');
  if (declaredLen !== null) {
    if (!/^\d+$/.test(declaredLen.trim())) return json(400, { error: 'invalid_content_length' });
    if (Number(declaredLen) > limits.maxRequestBodyBytes) {
      return json(413, { error: 'body_too_large' });
    }
  }

  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const bucketKey = installId
    ? `${media ? 'media' : 'api'}:install:${installId}`
    : `${media ? 'media' : 'api'}:${ip}`;
  const rate = await rateCheck(env, bucketKey, media);
  if (rate === 'limited') {
    return json(429, { error: 'rate_limited' }, { 'retry-after': '60' });
  }
  if (rate === 'unavailable' && limits.failClosed) {
    return json(503, { error: 'rate_limiter_unavailable' }, { 'retry-after': '60' });
  }

  const bytesPerMinute = media ? limits.mediaBytesPerMinute : limits.apiBytesPerMinute;
  const bytesPerSecond = media ? limits.mediaBytesPerSecond : limits.apiBytesPerSecond;
  const maxResponseBytes = media ? limits.maxMediaResponseBytes : limits.maxApiResponseBytes;
  if (bytesPerMinute > 0) {
    const now = Date.now();
    const b = bucketFor(bucketKey, bytesPerSecond * 4, now);
    if (b.usedInWindow >= bytesPerMinute) {
      return json(429, { error: 'byte_budget_exceeded' }, {
        'retry-after': String(retryAfterSeconds(b, now)),
      });
    }
  }

  try {
    let body: ArrayBuffer | null = null;
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      const read = await readBodyLimited(request, limits.maxRequestBodyBytes);
      if (read.tooLarge) return json(413, { error: 'body_too_large' });
      body = read.body;
    }
    const upstream = await fetchUpstream(target, request.method.toUpperCase(), headers, body, media);
    const noBody = request.method === 'HEAD' || upstream.status === 204 || upstream.status === 304;
    if (noBody || !upstream.body) {
      return new Response(null, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: cleanResponseHeaders(upstream.headers),
      });
    }
    // Pre-check pulito quando la lunghezza è dichiarata; il conteggio in
    // streaming sotto resta la garanzia per chunked/lunghezza bugiarda.
    const upstreamLen = Number(upstream.headers.get('content-length') || '0');
    if (Number.isFinite(upstreamLen) && upstreamLen > maxResponseBytes) {
      await upstream.body.cancel().catch(() => {});
      return json(502, { error: 'response_too_large' });
    }
    if (bytesPerMinute > 0 && Number.isFinite(upstreamLen) && upstreamLen > 0) {
      const now = Date.now();
      const b = bucketFor(bucketKey, bytesPerSecond * 4, now);
      if (b.usedInWindow + upstreamLen > bytesPerMinute) {
        await upstream.body.cancel().catch(() => {});
        return json(429, { error: 'byte_budget_exceeded' }, {
          'retry-after': String(retryAfterSeconds(b, now)),
        });
      }
    }
    return new Response(
      limitedResponseBody(upstream.body, {
        maxBytes: maxResponseBytes,
        bytesPerMinute,
        bytesPerSecond,
        bucketKey,
      }),
      {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: cleanResponseHeaders(upstream.headers),
      },
    );
  } catch {
    // Niente detail upstream nel body: può contenere URL firmati/host interni.
    return json(502, { error: 'upstream_failed' });
  }
}

export default {
  fetch: handle,
};
