// Relay cloud per la modalità "senza PC" dei browser (iPhone Safari incluso).
// Non è un proxy aperto: accetta solo host YouTube/googlevideo necessari a
// Innertube, riscrive gli header che i browser non possono impostare e applica
// rate-limit per IP. I byte audio passano in streaming, senza bufferizzazione.

export interface RateLimiterBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface RelayEnv {
  API_RATE?: RateLimiterBinding;
  MEDIA_RATE?: RateLimiterBinding;
}

import { CLIENT_HEADER, CLIENT_VALUE, isYouTubeHost, targetAllowed } from './contract';
import { DEFAULT_UPDATE_FEED } from '../../../src/shared/updateFeed';

const MAX_BODY_BYTES = 2 * 1024 * 1024;

function corsHeaders(extra?: HeadersInit): Headers {
  const h = new Headers(extra);
  h.set('access-control-allow-origin', '*');
  h.set('access-control-allow-methods', 'GET, POST, HEAD, OPTIONS');
  h.set('access-control-allow-headers', [
    'accept', 'accept-language', 'content-type', 'range', 'if-range',
    'x-oplay-client', 'x-mh-origin', 'x-mh-referer', 'x-mh-user-agent',
    'x-goog-visitor-id', 'x-youtube-client-name', 'x-youtube-client-version',
  ].join(', '));
  h.set('access-control-max-age', '86400');
  return h;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: corsHeaders({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }),
  });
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
  CLIENT_HEADER, 'x-mh-origin', 'x-mh-referer', 'x-mh-user-agent',
]);

function forwardable(name: string): boolean {
  const n = name.toLowerCase();
  if (BLOCKED.has(n)) return false;
  return DIRECT_FORWARD.has(n) || n.startsWith('x-goog-') || n.startsWith('x-youtube-');
}

function upstreamHeaders(request: Request, target: URL): Headers {
  const out = new Headers();
  for (const [name, value] of request.headers.entries()) {
    if (forwardable(name)) out.set(name, value);
  }

  const aliasedOrigin = request.headers.get('x-mh-origin');
  const aliasedReferer = request.headers.get('x-mh-referer');
  const aliasedUa = request.headers.get('x-mh-user-agent');
  if (isYouTubeHost(target.hostname)) {
    out.set('origin', aliasedOrigin || 'https://www.youtube.com');
    out.set('referer', aliasedReferer || 'https://www.youtube.com/');
  } else {
    if (aliasedOrigin) out.set('origin', aliasedOrigin);
    if (aliasedReferer) out.set('referer', aliasedReferer);
  }
  out.set('user-agent', aliasedUa || request.headers.get('user-agent') || 'Mozilla/5.0');
  return out;
}

function redirectLocation(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

async function fetchUpstream(target: URL, request: Request, headers: Headers, media: boolean): Promise<Response> {
  const method = request.method.toUpperCase();
  const init: RequestInit = {
    method,
    headers,
    redirect: 'manual',
    body: method === 'GET' || method === 'HEAD' ? undefined : request.body,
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
    if (!targetAllowed(next.href, media)) throw new Error('redirect verso host non consentito');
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
  h.set('access-control-expose-headers', 'content-type, content-length, content-range, accept-ranges, etag, last-modified');
  // Le URL googlevideo sono firmate e personali: niente cache condivisa edge.
  h.set('cache-control', 'no-store');
  return h;
}

async function limited(env: RelayEnv, key: string, media: boolean): Promise<boolean> {
  const limiter = media ? env.MEDIA_RATE : env.API_RATE;
  if (!limiter) return true;
  try {
    return (await limiter.limit({ key })).success;
  } catch {
    // Il rate-limit non deve diventare un single point of failure del player.
    return true;
  }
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

async function handle(request: Request, env: RelayEnv): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === '/health') {
    return json(200, { ok: true, service: 'oplay-relay' });
  }
  if (url.pathname === '/dl/android' || url.pathname === '/dl/windows') {
    return downloadRedirect(url.pathname, request);
  }
  const media = url.pathname === '/media';
  if (!media && url.pathname !== '/proxy') return json(404, { error: 'not_found' });

  if (request.method === 'OPTIONS') {
    const h = corsHeaders();
    // youtubei.js usa molteplici x-goog/x-youtube a seconda del client:
    // riflettiamo la richiesta preflight; l'allowlist vera resta quella
    // applicata agli header in upstreamHeaders().
    const requested = request.headers.get('access-control-request-headers');
    if (requested) h.set('access-control-allow-headers', requested);
    return new Response(null, { status: 204, headers: h });
  }
  if (media ? request.method !== 'GET' && request.method !== 'HEAD'
    : !['GET', 'POST', 'HEAD'].includes(request.method)) {
    return json(405, { error: 'method_not_allowed' });
  }
  // L'<audio> non può impostare header custom: il canale media accetta il
  // marker anche in query. Non è un segreto (il client è pubblico); serve a
  // filtrare l'uso casuale, mentre quota/allowlist fanno il lavoro vero.
  const markerOk = request.headers.get(CLIENT_HEADER) === CLIENT_VALUE
    || (media && url.searchParams.get('client') === CLIENT_VALUE);
  if (!markerOk) {
    return json(403, { error: 'client_required' });
  }

  const rawTarget = url.searchParams.get('url') || '';
  if (!rawTarget || !targetAllowed(rawTarget, media)) {
    return json(400, { error: 'target_not_allowed' });
  }
  const target = new URL(rawTarget);
  const len = Number(request.headers.get('content-length') || '0');
  if (Number.isFinite(len) && len > MAX_BODY_BYTES) return json(413, { error: 'body_too_large' });

  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  if (!await limited(env, `${media ? 'media' : 'api'}:${ip}`, media)) {
    return new Response(JSON.stringify({ error: 'rate_limited' }), {
      status: 429,
      headers: corsHeaders({ 'content-type': 'application/json; charset=utf-8', 'retry-after': '60', 'cache-control': 'no-store' }),
    });
  }

  try {
    const upstream = await fetchUpstream(target, request, upstreamHeaders(request, target), media);
    const noBody = request.method === 'HEAD' || upstream.status === 204 || upstream.status === 304;
    return new Response(noBody ? null : upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: cleanResponseHeaders(upstream.headers),
    });
  } catch (err) {
    return json(502, { error: 'upstream_failed', detail: err instanceof Error ? err.message : String(err) });
  }
}


export default {
  fetch: handle,
};
