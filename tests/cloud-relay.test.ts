import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../cloud/relay/src/worker';
import { CLIENT_HEADER, CLIENT_VALUE, targetAllowed } from '../cloud/relay/src/contract';

const RELAY = 'https://oplay-relay.example.workers.dev';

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
    const res = await worker.fetch(req, {});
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
    const res = await worker.fetch(relayRequest('/media', first), {});
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('audio');
    expect(upstream).toHaveBeenCalledTimes(2);

    upstream.mockReset();
    upstream.mockImplementation(async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }));
    const bad = await worker.fetch(relayRequest('/media', first), {});
    expect(bad.status).toBe(502);
  });

  it('accetta il marker in query sul canale media (l elemento audio non manda header)', async () => {
    const upstream = vi.fn(async () => new Response('audio', { headers: { 'content-type': 'audio/mp4' } }));
    vi.stubGlobal('fetch', upstream);
    const target = 'https://rr1---sn-a.googlevideo.com/videoplayback?x=1';
    const req = new Request(`${RELAY}/media?url=${encodeURIComponent(target)}&client=${encodeURIComponent(CLIENT_VALUE)}`);
    const res = await worker.fetch(req, {});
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
