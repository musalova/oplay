import cloudRelayConfig from '../../shared/cloud-relay.json';
// Client del relay cloud per i browser che non possono parlare con YouTube
// (CORS), iPhone Safari in primis. Il Worker fa SOLO da passthrough verso gli
// host della allowlist; qui decidiamo quali richieste devono passare di là.

export const CLOUD_RELAY_KEY = 'mh-cloud-relay';
// Valore cucito nella release dopo il deploy del Worker. Il feed pubblico può
// sostituirlo senza aggiornare l'app (learnCloudRelay): se il relay cambia
// hostname non restano fuori gli installati.
export const DEFAULT_CLOUD_RELAY = typeof cloudRelayConfig.url === 'string' ? cloudRelayConfig.url : '';
export const CLOUD_RELAY_CLIENT = 'oplay-relay-client/1';
// Token per installazione vero (Fase 2.5): access token firmato 24h emesso
// dal Worker dopo registrazione con invito monouso, viaggia SOLO come
// header API. Per <audio> niente credenziale lunga in query: cookie
// HttpOnly same-origin oppure ticket media 10 minuti legato alla risorsa
// (relayIdentity.ts). Nessun segreto statico condiviso nel client.
export const CLOUD_RELAY_INSTALL_TOKEN_HEADER = 'x-oplay-install-token';

function loopback(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
}

export function normalizeCloudRelay(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s || s.length > 300) return '';
  try {
    const u = new URL(s);
    if (u.username || u.password) return '';
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback(u.hostname))) return '';
    u.hash = '';
    u.search = '';
    return u.href.replace(/\/+$/, '');
  } catch { return ''; }
}

export function learnCloudRelay(raw: unknown): void {
  const url = normalizeCloudRelay(raw);
  if (!url) return;
  try { localStorage.setItem(CLOUD_RELAY_KEY, url); } catch { /* storage pieno/disabilitato */ }
}


export function isCloudRelayOrigin(): boolean {
  try { return location.hostname.endsWith('.workers.dev'); } catch { return false; }
}

function sameOriginRelay(): string {
  try {
    // La web app pubblica è servita dalla STESSA Worker che espone /proxy e
    // /media: su workers.dev il relay si scopre dall'origine senza hostname
    // cucito nel bundle. Ha priorità sull'URL cucito (DEFAULT) perché è il
    // deploy più specifico: in produzione coincidono, mentre una preview/
    // staging deve testare il PROXY /proxy-/media, non quello di produzione.
    // Restano sopra solo gli override localStorage (feed fidato/test manuali).
    if (isCloudRelayOrigin()) return normalizeCloudRelay(location.origin);
  } catch { /* ambiente non-browser/test */ }
  return '';
}

export function cloudRelayBase(): string {
  try {
    return normalizeCloudRelay(localStorage.getItem(CLOUD_RELAY_KEY))
      || sameOriginRelay()
      || normalizeCloudRelay(DEFAULT_CLOUD_RELAY);
  } catch { return sameOriginRelay() || normalizeCloudRelay(DEFAULT_CLOUD_RELAY); }
}

const EXACT_HOSTS = new Set([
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

export function cloudRelayHostAllowed(host: string): boolean {
  const h = host.toLowerCase();
  return EXACT_HOSTS.has(h) || h.endsWith('.googlevideo.com') || h.endsWith('.ytimg.com');
}

export function isGoogleVideoUrl(raw: string): boolean {
  try { return new URL(raw).hostname.toLowerCase().endsWith('.googlevideo.com'); } catch { return false; }
}

function targetForRelay(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && cloudRelayHostAllowed(u.hostname);
  } catch { return false; }
}

// URL esterno del relay per una richiesta API (/proxy) o media (/media).
export function cloudRelayUrl(target: string, media = false): string {
  const base = cloudRelayBase();
  if (!base || !targetForRelay(target)) return '';
  if (target.startsWith(`${base}/`)) return ''; // mai re-instradare il relay in sé stesso
  return `${base}${media ? '/media' : '/proxy'}?url=${encodeURIComponent(target)}`;
}

// URL media senza credenziale (dual-mode / cookie same-origin): la versione
// con ticket per il cross-origin è relayMediaUrl in relayIdentity.ts.
export function cloudRelayMediaUrl(target: string): string {
  const base = cloudRelayBase();
  if (!base || !isGoogleVideoUrl(target) || target.startsWith(`${base}/`)) return target;
  return `${base}/media?url=${encodeURIComponent(target)}&client=${encodeURIComponent(CLOUD_RELAY_CLIENT)}`;
}
