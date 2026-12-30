// Contratto condiviso del relay: tenuto fuori dal modulo entrypoint perché
// workerd interpreta ogni export del main come handler/binding e rifiuta le
// costanti. Test e Worker importano da qui.

export const CLIENT_HEADER = 'x-oplay-client';
export const CLIENT_VALUE = 'oplay-relay-client/1';
// Token per installazione VERO (Fase 2.5, decisione Ivano): ogni
// installazione ha una chiave ECDSA propria, il Worker rilascia access
// token firmati a vita breve (installAuth.ts). L'enforcement è un flag
// separato dal provisioning (RELAY_REQUIRE_INSTALL_TOKEN, spento di
// default per il rollout graduale): i client nuovi si provisionano mentre
// è spento, poi si accende senza rompere chi è già registrato.
export const INSTALL_TOKEN_HEADER = 'x-oplay-install-token';
// Cookie HttpOnly same-origin per il canale media (<audio> non manda
// header): stesso access token breve, mai in query/cronologia.
export const INSTALL_COOKIE_NAME = 'oplay_relay_access';
// Fallback media cross-origin: ticket breve legato alla singola risorsa,
// mai la credenziale di installazione in query.
export const MEDIA_TICKET_PARAM = 'media_ticket';
export const ACCESS_TOKEN_TTL_SECONDS = 24 * 3600;
export const MEDIA_TICKET_TTL_SECONDS = 600;
export const CHALLENGE_TTL_SECONDS = 120;
export const REFRESH_FAMILY_TTL_SECONDS = 30 * 24 * 3600;
export const MAX_TARGET_LENGTH = 8192;

export const EXACT_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'suggestqueries-clients6.youtube.com',
  'youtubei.googleapis.com',
  'jnn-pa.googleapis.com',
  'www.gstatic.com',
  'ssl.gstatic.com',
]);

export function hostAllowed(host: string): boolean {
  const h = host.toLowerCase();
  return EXACT_HOSTS.has(h)
    || h.endsWith('.googlevideo.com')
    || h.endsWith('.ytimg.com');
}

export function isYouTubeHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === 'youtube.com' || h.endsWith('.youtube.com') || h === 'youtubei.googleapis.com';
}

export function isGoogleVideoHost(host: string): boolean {
  return host.toLowerCase().endsWith('.googlevideo.com');
}

export function targetAllowed(raw: string, media = false): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password) return false;
    if ((u.port && u.port !== '443') || u.href.length > MAX_TARGET_LENGTH) return false;
    if (!hostAllowed(u.hostname)) return false;
    return media ? isGoogleVideoHost(u.hostname) : true;
  } catch {
    return false;
  }
}

// --- Limiti configurabili (Fase 2.5) -------------------------------------
// Tutti i tetti sono variabili d'ambiente del Worker (wrangler `vars`, mai
// segreti): si possono stringere/allargare senza toccare il codice. I
// default sono volutamente larghi per non rompere l'uso iPhone/web senza
// PC (audio anche lungo, risposte player/search, NAT condivisi): sono tetti
// anti-abuso, non quote d'uso normale. 0 disattiva budget/banda al minuto e
// al secondo; i tetti per singola risposta devono restare positivi.

export interface RelayLimits {
  maxRequestBodyBytes: number;
  maxApiResponseBytes: number;
  maxMediaResponseBytes: number;
  apiBytesPerMinute: number;
  mediaBytesPerMinute: number;
  apiBytesPerSecond: number;
  mediaBytesPerSecond: number;
  failClosed: boolean;
  requireInstallToken: boolean;
  enrollmentMode: 'open' | 'invite' | 'closed';
}

const MiB = 1024 * 1024;

export const DEFAULT_RELAY_LIMITS: RelayLimits = {
  maxRequestBodyBytes: 2 * MiB,
  maxApiResponseBytes: 16 * MiB,
  maxMediaResponseBytes: 256 * MiB,
  apiBytesPerMinute: 64 * MiB,
  mediaBytesPerMinute: 512 * MiB,
  apiBytesPerSecond: 2 * MiB,
  mediaBytesPerSecond: 4 * MiB,
  // Fail-closed di default: se il binding rate-limit manca o errora, il
  // relay risponde 503 invece di diventare un proxy senza quota. Chi
  // preferisce la disponibilità alla quota può mettere
  // RELAY_FAIL_CLOSED=false: i tetti byte/banda in-Worker restano attivi
  // comunque, si perde solo il rate-limit per IP di Cloudflare.
  failClosed: true,
  requireInstallToken: false,
  // Direzione approvata (review Sasha): invito monouso come prova, perché
  // l'auto-registrazione aperta non è un gating vero e un account è
  // sproporzionato ora. 'open' resta solo per test/rollout controllato,
  // 'closed' blocca le nuove registrazioni lasciando rinnovi/revoche.
  // Scelta finale invito/account e canale inviti: a Ivano.
  enrollmentMode: 'invite',
};

export type RelayEnvVars = Record<string, string | undefined>;

function parseBytes(
  env: RelayEnvVars,
  name: string,
  fallback: number,
  errors: string[],
  allowZero: boolean,
): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(raw.trim())) {
    errors.push(name);
    return fallback;
  }
  const value = Number(raw);
  const min = allowZero ? 0 : 1024;
  if (!Number.isSafeInteger(value) || value < min || value > 1024 * MiB) {
    errors.push(name);
    return fallback;
  }
  return value;
}

function parseBool(env: RelayEnvVars, name: string, fallback: boolean, errors: string[]): boolean {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const v = raw.trim().toLowerCase();
  if (v === 'true' || v === '1') return true;
  if (v === 'false' || v === '0') return false;
  errors.push(name);
  return fallback;
}

function parseEnrollmentMode(
  env: RelayEnvVars,
  errors: string[],
): RelayLimits['enrollmentMode'] {
  const raw = env.RELAY_ENROLLMENT_MODE;
  if (raw === undefined || raw === '') return DEFAULT_RELAY_LIMITS.enrollmentMode;
  const v = raw.trim().toLowerCase();
  if (v === 'open' || v === 'invite' || v === 'closed') return v;
  errors.push('RELAY_ENROLLMENT_MODE');
  return DEFAULT_RELAY_LIMITS.enrollmentMode;
}

export function parseRelayLimits(env: RelayEnvVars): { limits: RelayLimits; errors: string[] } {
  const errors: string[] = [];
  const d = DEFAULT_RELAY_LIMITS;
  const limits: RelayLimits = {
    maxRequestBodyBytes: parseBytes(env, 'RELAY_MAX_REQUEST_BODY_BYTES', d.maxRequestBodyBytes, errors, false),
    maxApiResponseBytes: parseBytes(env, 'RELAY_MAX_API_RESPONSE_BYTES', d.maxApiResponseBytes, errors, false),
    maxMediaResponseBytes: parseBytes(env, 'RELAY_MAX_MEDIA_RESPONSE_BYTES', d.maxMediaResponseBytes, errors, false),
    apiBytesPerMinute: parseBytes(env, 'RELAY_API_BYTES_PER_MINUTE', d.apiBytesPerMinute, errors, true),
    mediaBytesPerMinute: parseBytes(env, 'RELAY_MEDIA_BYTES_PER_MINUTE', d.mediaBytesPerMinute, errors, true),
    apiBytesPerSecond: parseBytes(env, 'RELAY_API_BYTES_PER_SECOND', d.apiBytesPerSecond, errors, true),
    mediaBytesPerSecond: parseBytes(env, 'RELAY_MEDIA_BYTES_PER_SECOND', d.mediaBytesPerSecond, errors, true),
    failClosed: parseBool(env, 'RELAY_FAIL_CLOSED', d.failClosed, errors),
    requireInstallToken: parseBool(env, 'RELAY_REQUIRE_INSTALL_TOKEN', d.requireInstallToken, errors),
    enrollmentMode: parseEnrollmentMode(env, errors),
  };
  return { limits, errors };
}

// --- Contratto header aliasati -------------------------------------------
// Origin/Referer/User-Agent sono vietati ai browser: il client li aliasa in
// x-mh-* e il Worker li ripristina. Senza validazione chiunque potrebbe far
// dire al Worker un Origin arbitrario verso YouTube: gli alias sono quindi
// accettati solo se coerenti col contratto (https, host YouTube, lunghezze
// sane, niente caratteri di controllo). Valore invalido = 400, mai
// inoltro silenzioso.

function hasControlChars(v: string): boolean {
  for (let i = 0; i < v.length; i++) {
    const c = v.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}

function youtubePageHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === 'youtube.com' || h === 'www.youtube.com'
    || h === 'm.youtube.com' || h === 'music.youtube.com';
}

export function validAliasedOrigin(raw: string | null): string | null {
  if (!raw || raw.length > 256 || hasControlChars(raw)) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    if (u.port && u.port !== '443') return null;
    if (!youtubePageHost(u.hostname)) return null;
    // Un Origin è scheme://host[:port] senza path/query/fragment.
    if (u.pathname !== '/' || u.search || u.hash) return null;
    return u.origin;
  } catch {
    return null;
  }
}

export function validAliasedReferer(raw: string | null): string | null {
  if (!raw || raw.length > 2048 || hasControlChars(raw)) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    if (u.port && u.port !== '443') return null;
    if (!youtubePageHost(u.hostname)) return null;
    return u.href;
  } catch {
    return null;
  }
}

export function validAliasedUserAgent(raw: string | null): string | null {
  if (!raw || raw.length > 512 || hasControlChars(raw)) return null;
  const v = raw.trim();
  return v ? v : null;
}

// Header x-goog-*/x-youtube-* di Innertube: nomi stretti e valori limitati,
// così il canale non diventa un vettore per header arbitrari verso upstream.
export function validUpstreamHeader(name: string, value: string): boolean {
  const n = name.toLowerCase();
  if (!/^[a-z0-9-]+$/.test(n)) return false;
  if (value.length > 8192 || hasControlChars(value)) return false;
  return true;
}

export function validRangeHeader(raw: string): boolean {
  // Forma singola bytes=start-end | bytes=start- | bytes=-suffix: è quella
  // che usano <audio> e i probe; multi-range non serve al player.
  return /^bytes=(?:\d+-\d*|-\d+)$/.test(raw.trim());
}
