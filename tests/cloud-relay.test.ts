import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../cloud/relay/src/worker';
import {
  CLIENT_HEADER, CLIENT_VALUE, DEFAULT_RELAY_LIMITS, INSTALL_TOKEN_HEADER,
  parseRelayLimits, targetAllowed, validAliasedOrigin,
} from '../cloud/relay/src/contract';

const RELAY = 'https://oplay-relay.example.workers.dev';

// Fail-closed di default (Fase 2.5): senza binding rate-limit il relay
// risponde 503, quindi i test del percorso felice passano limiter ok.
function okEnv(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    API_RATE: { limit: vi.fn(async () => ({ success: true })) },
    MEDIA_RATE: { limit: vi.fn(async () => ({ success: true })) },
    ...extra,
  };
}

function relayRequest(path: string, target: string, init?: RequestInit): Request {
  return new Request(`${RELAY}${path}?url=${encodeURIComponent(target)}`, {
    ...init,
    headers: {
      [CLIENT_HEADER]: CLIENT_VALUE,
      'cf-connecting-ip': '203.0.113.10',
      ...(init?.headers || {}),
    },
  });
}

describe('allowlist del relay cloud', () => {
  it('accetta solo HTTPS e host necessari a YouTube/Innertube', () => {
    expect(targetAllowed('https://www.youtube.com/youtubei/v1/search')).toBe(true);
    expect(targetAllowed('https://youtubei.googleapis.com/youtubei/v1/player')).toBe(true);
    expect(targetAllowed('https://rr1---sn-abc.googlevideo.com/videoplayback?x=1')).toBe(true);
    expect(targetAllowed('https://i.ytimg.com/vi/abc/hqdefault.jpg')).toBe(true);
    expect(targetAllowed('https://www.gstatic.com/youtube/player.js')).toBe(true);
  });

  it('rifiuta open proxy, credenziali, HTTP e porte non standard', () => {
    expect(targetAllowed('https://example.com/')).toBe(false);
    expect(targetAllowed('http://www.youtube.com/youtubei/v1/search')).toBe(false);
    expect(targetAllowed('https://user:pass@www.youtube.com/youtubei/v1/search')).toBe(false);
    expect(targetAllowed('https://www.youtube.com:444/youtubei/v1/search')).toBe(false);
    expect(targetAllowed('notaurl')).toBe(false);
  });

  it('il canale media accetta solo googlevideo', () => {
    expect(targetAllowed('https://rr1---sn-abc.googlevideo.com/videoplayback?x=1', true)).toBe(true);
    expect(targetAllowed('https://www.youtube.com/youtubei/v1/player', true)).toBe(false);
    expect(targetAllowed('https://i.ytimg.com/vi/abc/hqdefault.jpg', true)).toBe(false);
  });
});

describe('redirect download pubblici', () => {
  afterEach(() => vi.unstubAllGlobals());

  it("android: 302 diretto all'APK del feed senza toccare la rete", async () => {
    const upstream = vi.fn();
    vi.stubGlobal('fetch', upstream);
    const res = await worker.fetch(new Request(`${RELAY}/dl/android`), {});
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://github.com/musalova/oplay/releases/latest/download/OPLAY-Android.apk');
    expect(upstream).not.toHaveBeenCalled();
  });

  it("windows: risolve latest.yml e rimanda all'installer della release corrente", async () => {
    const yml = [
      'version: 9.9.9',
      'files:',
      '  - url: OPLAY-Setup-9.9.9.exe',
      '    sha512: abc',
      'path: OPLAY-Setup-9.9.9.exe',
      '',
    ].join('\n');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(yml, { status: 200 })));
    const res = await worker.fetch(new Request(`${RELAY}/dl/windows`), {});
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://github.com/musalova/oplay/releases/latest/download/OPLAY-Setup-9.9.9.exe');
  });

  it('windows: se GitHub non risponde ripiega sulla pagina release', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 404 })));
    // cache del modulo eventualmente popolata dal test precedente: il fallback
    // si verifica solo a cache fredda — il test forza il modulo fresco.
    vi.resetModules();
    const fresh = (await import('../cloud/relay/src/worker')).default;
    const res = await fresh.fetch(new Request(`${RELAY}/dl/windows`), {});
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://github.com/musalova/oplay/releases/latest');
  });

  it('rifiuta metodi diversi da GET/HEAD', async () => {
    const res = await worker.fetch(new Request(`${RELAY}/dl/android`, { method: 'POST' }), {});
    expect(res.status).toBe(405);
  });
});

describe('worker relay', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('risponde al preflight CORS senza toccare upstream', async () => {
    const upstream = vi.fn();
    vi.stubGlobal('fetch', upstream);
    const req = new Request(`${RELAY}/proxy?url=${encodeURIComponent('https://www.youtube.com/youtubei/v1/search')}`, { method: 'OPTIONS' });
    const res = await worker.fetch(req, {});
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(upstream).not.toHaveBeenCalled();
  });

  it('ripristina origin/referer vietati dagli alias e non propaga cookie', async () => {
    const upstream = vi.fn(async () => new Response('{"ok":true}', {
      status: 200,
      headers: { 'content-type': 'application/json', 'set-cookie': 'SID=secret' },
    }));
    vi.stubGlobal('fetch', upstream);
    const req = relayRequest('/proxy', 'https://www.youtube.com/youtubei/v1/search', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-mh-origin': 'https://music.youtube.com',
        'x-mh-referer': 'https://music.youtube.com/',
        'x-mh-user-agent': 'Mozilla/5.0 TestAgent',
        cookie: 'SID=secret',
        'x-goog-visitor-id': 'visitor-1',
      },
      body: '{}',
    });
    const res = await worker.fetch(req, okEnv());
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(upstream).toHaveBeenCalledTimes(1);
    const init = (upstream.mock.calls[0] as unknown[])[1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get('origin')).toBe('https://music.youtube.com');
    expect(headers.get('referer')).toBe('https://music.youtube.com/');
    expect(headers.get('user-agent')).toBe('Mozilla/5.0 TestAgent');
    expect(headers.get('cookie')).toBeNull();
    expect(headers.get('x-goog-visitor-id')).toBe('visitor-1');
    expect(headers.get('x-oplay-client')).toBeNull();
  });

  it('richiede il marker client e applica il rate-limit per IP', async () => {
    const upstream = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', upstream);
    const noMarker = new Request(`${RELAY}/proxy?url=${encodeURIComponent('https://www.youtube.com/youtubei/v1/search')}`);
    expect((await worker.fetch(noMarker, {})).status).toBe(403);

    const env = {
      API_RATE: { limit: vi.fn(async () => ({ success: false })) },
    };
    const res = await worker.fetch(relayRequest('/proxy', 'https://www.youtube.com/youtubei/v1/search'), env);
    expect(res.status).toBe(429);
    expect(env.API_RATE.limit).toHaveBeenCalledWith({ key: 'api:203.0.113.10' });
    expect(upstream).not.toHaveBeenCalled();
  });

  it('segue redirect googlevideo solo se restano nella allowlist', async () => {
    const first = 'https://rr1---sn-a.googlevideo.com/videoplayback?x=1';
    const second = 'https://rr2---sn-b.googlevideo.com/videoplayback?x=2';
    const upstream = vi.fn(async (input: string | URL | Request) => {
      const u = String(input instanceof Request ? input.url : input);
      if (u === first) return new Response(null, { status: 302, headers: { location: second } });
      return new Response('audio', { status: 200, headers: { 'content-type': 'audio/mp4' } });
    });
    vi.stubGlobal('fetch', upstream);
    const res = await worker.fetch(relayRequest('/media', first), okEnv());
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('audio');
    expect(upstream).toHaveBeenCalledTimes(2);

    upstream.mockReset();
    upstream.mockImplementation(async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }));
    const bad = await worker.fetch(relayRequest('/media', first), okEnv());
    expect(bad.status).toBe(502);
  });

  it('accetta il marker in query sul canale media (l elemento audio non manda header)', async () => {
    const upstream = vi.fn(async () => new Response('audio', { headers: { 'content-type': 'audio/mp4' } }));
    vi.stubGlobal('fetch', upstream);
    const target = 'https://rr1---sn-a.googlevideo.com/videoplayback?x=1';
    const req = new Request(`${RELAY}/media?url=${encodeURIComponent(target)}&client=${encodeURIComponent(CLIENT_VALUE)}`, {
      headers: { 'cf-connecting-ip': '203.0.113.11' },
    });
    const res = await worker.fetch(req, okEnv());
    expect(res.status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it('rifiuta target fuori allowlist e metodi non adatti al canale media', async () => {
    const upstream = vi.fn();
    vi.stubGlobal('fetch', upstream);
    expect((await worker.fetch(relayRequest('/proxy', 'https://evil.example/'), {})).status).toBe(400);
    expect((await worker.fetch(relayRequest('/media', 'https://rr1---sn-a.googlevideo.com/videoplayback', { method: 'POST' }), {})).status).toBe(405);
    expect(upstream).not.toHaveBeenCalled();
  });
});

describe('relay Fase 2.5: limiti, fail-closed, contratto header, enforcement token', () => {
  afterEach(() => vi.unstubAllGlobals());

  const SEARCH = 'https://www.youtube.com/youtubei/v1/search';
  const MEDIA = 'https://rr1---sn-a.googlevideo.com/videoplayback?x=1';
  let ipSeq = 20;
  const freshIp = (): string => `198.51.100.${ipSeq++}`;

  it('parse limiti: default larghi, override env, 0 disattiva budget/banda, invalidi segnalati', () => {
    const base = parseRelayLimits({});
    expect(base.errors).toEqual([]);
    expect(base.limits).toEqual(DEFAULT_RELAY_LIMITS);
    expect(base.limits.failClosed).toBe(true);
    expect(base.limits.requireInstallToken).toBe(false);
    const custom = parseRelayLimits({
      RELAY_MAX_MEDIA_RESPONSE_BYTES: '1048576',
      RELAY_MEDIA_BYTES_PER_MINUTE: '0',
      RELAY_FAIL_CLOSED: 'false',
    });
    expect(custom.errors).toEqual([]);
    expect(custom.limits.maxMediaResponseBytes).toBe(1048576);
    expect(custom.limits.mediaBytesPerMinute).toBe(0);
    expect(custom.limits.failClosed).toBe(false);
    const bad = parseRelayLimits({ RELAY_MAX_API_RESPONSE_BYTES: 'tanti', RELAY_FAIL_CLOSED: 'forse' });
    expect(bad.errors).toEqual(['RELAY_MAX_API_RESPONSE_BYTES', 'RELAY_FAIL_CLOSED']);
    expect(bad.limits.maxApiResponseBytes).toBe(DEFAULT_RELAY_LIMITS.maxApiResponseBytes);
  });

  it('fail-closed di default: binding rate-limit assente o in errore = 503, fail-open solo se configurato', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok')));
    const req = (): Request => relayRequest('/proxy', SEARCH, { headers: { 'cf-connecting-ip': freshIp() } });
    expect((await worker.fetch(req(), {})).status).toBe(503);
    expect((await worker.fetch(req(), { RELAY_FAIL_CLOSED: 'false' })).status).toBe(200);
    const throwing = { API_RATE: { limit: vi.fn(async () => { throw new Error('binding giù'); }) } };
    expect((await worker.fetch(req(), throwing)).status).toBe(503);
    expect((await worker.fetch(req(), { ...throwing, RELAY_FAIL_CLOSED: 'false' })).status).toBe(200);
  });

  it('configurazione invalida: 503 fail-closed, default con fail-open esplicito; health la dichiara', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok')));
    const req = (): Request => relayRequest('/proxy', SEARCH, { headers: { 'cf-connecting-ip': freshIp() } });
    expect((await worker.fetch(req(), okEnv({ RELAY_MAX_API_RESPONSE_BYTES: 'tanti' }))).status).toBe(503);
    const open = await worker.fetch(req(), okEnv({
      RELAY_MAX_API_RESPONSE_BYTES: 'tanti',
      RELAY_FAIL_CLOSED: 'false',
    }));
    expect(open.status).toBe(200);
    const health = await worker.fetch(new Request(`${RELAY}/health`), { RELAY_MAX_API_RESPONSE_BYTES: 'tanti' });
    const body = await health.json() as { configOk: boolean; failClosed: boolean };
    expect(body.configOk).toBe(false);
    expect(body.failClosed).toBe(true);
  });

  it('body richiesta: cap reale in streaming anche senza Content-Length dichiarato', async () => {
    const upstream = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', upstream);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(1500));
        controller.enqueue(new Uint8Array(1500));
        controller.close();
      },
    });
    const req = new Request(`${RELAY}/proxy?url=${encodeURIComponent(SEARCH)}`, {
      method: 'POST',
      headers: { [CLIENT_HEADER]: CLIENT_VALUE, 'cf-connecting-ip': freshIp(), 'content-type': 'application/json' },
      body: stream,
      // Node/undici richiede duplex per body in streaming (workerd no).
      duplex: 'half',
    } as RequestInit);
    const res = await worker.fetch(req, okEnv({ RELAY_MAX_REQUEST_BODY_BYTES: '2048' }));
    expect(res.status).toBe(413);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('risposta: Content-Length oltre cap rifiutato pulito, stream chunked tagliato al cap reale', async () => {
    const declared = vi.fn(async () => new Response('x'.repeat(4096), {
      headers: { 'content-length': '4096' },
    }));
    vi.stubGlobal('fetch', declared);
    const env = okEnv({ RELAY_MAX_API_RESPONSE_BYTES: '2048' });
    const res = await worker.fetch(
      relayRequest('/proxy', SEARCH, { headers: { 'cf-connecting-ip': freshIp() } }),
      env,
    );
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toBe('response_too_large');

    const chunked = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(1500));
        controller.enqueue(new Uint8Array(1500));
        controller.close();
      },
    })));
    vi.stubGlobal('fetch', chunked);
    const streamed = await worker.fetch(
      relayRequest('/proxy', SEARCH, { headers: { 'cf-connecting-ip': freshIp() } }),
      env,
    );
    expect(streamed.status).toBe(200);
    await expect(streamed.arrayBuffer()).rejects.toThrow();
  });

  it('budget byte/minuto per IP: oltre tetto 429 con Retry-After, IP diversi indipendenti', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('x'.repeat(1500), {
      headers: { 'content-length': '1500', 'content-type': 'audio/mp4' },
    })));
    const env = okEnv({ RELAY_MEDIA_BYTES_PER_MINUTE: '2048' });
    const ip = freshIp();
    const first = await worker.fetch(relayRequest('/media', MEDIA, { headers: { 'cf-connecting-ip': ip } }), env);
    expect(first.status).toBe(200);
    expect((await first.arrayBuffer()).byteLength).toBe(1500);
    const second = await worker.fetch(relayRequest('/media', MEDIA, { headers: { 'cf-connecting-ip': ip } }), env);
    expect(second.status).toBe(429);
    expect(second.headers.get('retry-after')).toBeTruthy();
    const other = await worker.fetch(
      relayRequest('/media', MEDIA, { headers: { 'cf-connecting-ip': freshIp() } }),
      env,
    );
    expect(other.status).toBe(200);
    await other.arrayBuffer();
  });

  it('banda byte/secondo per IP: rallenta oltre il burst senza tagliare lo stream', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(45_000), {
      headers: { 'content-type': 'audio/mp4' },
    })));
    const env = okEnv({
      RELAY_MEDIA_BYTES_PER_SECOND: '10000',
      RELAY_MEDIA_BYTES_PER_MINUTE: '0',
    });
    const started = Date.now();
    const res = await worker.fetch(
      relayRequest('/media', MEDIA, { headers: { 'cf-connecting-ip': freshIp() } }),
      env,
    );
    expect(res.status).toBe(200);
    expect((await res.arrayBuffer()).byteLength).toBe(45_000);
    // Burst = 4s di banda (40.000 byte): i 5.000 eccedenti aspettano ~0,5s.
    expect(Date.now() - started).toBeGreaterThanOrEqual(400);
  });

  it('contratto header: alias fuori allowlist, range malformato e header Innertube fuori forma = 400', async () => {
    const upstream = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', upstream);
    const attempt = (headers: Record<string, string>): Promise<Response> => worker.fetch(
      relayRequest('/proxy', SEARCH, { headers: { 'cf-connecting-ip': freshIp(), ...headers } }),
      okEnv(),
    );
    expect(validAliasedOrigin('https://music.youtube.com')).toBe('https://music.youtube.com');
    expect(validAliasedOrigin('https://evil.example')).toBeNull();
    expect((await attempt({ 'x-mh-origin': 'https://evil.example' })).status).toBe(400);
    expect((await attempt({ 'x-mh-referer': 'https://evil.example/watch' })).status).toBe(400);
    expect((await attempt({ 'x-mh-user-agent': 'x'.repeat(600) })).status).toBe(400);
    expect((await attempt({ range: 'bytes=0-1,5-9' })).status).toBe(400);
    expect((await attempt({ 'x-goog-visitor-id': 'v'.repeat(9000) })).status).toBe(400);
    expect((await attempt({ range: 'bytes=0-99', 'x-mh-origin': 'https://www.youtube.com' })).status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it('preflight riflette solo header del contratto', async () => {
    const req = new Request(`${RELAY}/proxy?url=${encodeURIComponent(SEARCH)}`, {
      method: 'OPTIONS',
      headers: { 'access-control-request-headers': `x-oplay-client, x-goog-visitor-id, x-evil, authorization, x-goog-${'a'.repeat(100)}, x-youtube-bad_name` },
    });
    const res = await worker.fetch(req, {});
    expect(res.status).toBe(204);
    const allowed = res.headers.get('access-control-allow-headers') || '';
    expect(allowed).toContain('x-oplay-client');
    expect(allowed).toContain('x-goog-visitor-id');
    expect(allowed).not.toContain('x-evil');
    expect(allowed).not.toContain('authorization');
    // Forma/lunghezza validate, non solo prefisso (review Sasha).
    expect(allowed).not.toContain('a'.repeat(100));
    expect(allowed).not.toContain('x-youtube-bad_name');
  });

  it('enforcement senza registro/chiave: 503 mai fail-open; spento: dual-mode anonimo', async () => {
    const upstream = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', upstream);
    const req = (headers: Record<string, string> = {}): Request => relayRequest('/proxy', SEARCH, {
      headers: { 'cf-connecting-ip': freshIp(), ...headers },
    });
    // Dual-mode (default): client vecchi senza token restano compatibili.
    expect((await worker.fetch(req(), okEnv())).status).toBe(200);
    // Enforcement acceso ma identità non configurata: 503, mai fail-open.
    expect((await worker.fetch(req(), okEnv({ RELAY_REQUIRE_INSTALL_TOKEN: 'true' }))).status).toBe(503);
    // Token presente ma non verificabile in dual-mode: ignorato, anonimo
    // rate-limitato, mai fidato e mai inoltrato upstream.
    const res = await worker.fetch(
      req({ [INSTALL_TOKEN_HEADER]: 'v1.finto.finto' }), okEnv(),
    );
    expect(res.status).toBe(200);
    const init = (upstream.mock.calls.at(-1) as unknown[])[1] as RequestInit;
    expect(new Headers(init.headers).get(INSTALL_TOKEN_HEADER)).toBeNull();
  });
});
