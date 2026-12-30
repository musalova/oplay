import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CLOUD_RELAY_CLIENT, CLOUD_RELAY_KEY, cloudRelayBase, cloudRelayMediaUrl,
  cloudRelayUrl, normalizeCloudRelay,
} from '../src/renderer/src/cloudRelay';

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => false, getPlatform: () => 'web' },
  CapacitorHttp: { request: vi.fn() },
  registerPlugin: () => ({ addListener: () => ({ remove: () => {} }) }),
}));

function mkStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, String(v)); },
    removeItem: (k: string) => { data.delete(k); },
    clear: () => data.clear(),
    key: (i: number) => [...data.keys()][i] ?? null,
    get length() { return data.size; },
    _data: data,
  };
}

function setupBrowser(host = 'oplay.example') {
  const storage = mkStorage();
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('location', { hostname: host, origin: `https://${host}`, protocol: 'https:' });
  vi.stubGlobal('window', { navigator: { userAgent: 'test' } });
  return storage;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('configurazione cloud relay renderer', () => {
  it('accetta solo https o loopback http e normalmente scopre il relay same-origin su workers.dev', () => {
    setupBrowser('oplay-relay.testuser.workers.dev');
    expect(normalizeCloudRelay('https://relay.example/')).toBe('https://relay.example');
    expect(normalizeCloudRelay('http://relay.example')).toBe('');
    expect(normalizeCloudRelay('http://127.0.0.1:8787')).toBe('http://127.0.0.1:8787');
    expect(cloudRelayBase()).toBe('https://oplay-relay.testuser.workers.dev');
  });

  it('costruisce URL proxy/media senza re-instradare il relay in sé stesso', () => {
    const storage = setupBrowser();
    storage.setItem(CLOUD_RELAY_KEY, 'https://relay.example');
    const yt = 'https://www.youtube.com/youtubei/v1/search?x=1';
    expect(cloudRelayUrl(yt)).toBe(`https://relay.example/proxy?url=${encodeURIComponent(yt)}`);
    const gv = 'https://rr1---sn-a.googlevideo.com/videoplayback?x=1';
    expect(cloudRelayUrl(gv, true)).toBe(`https://relay.example/media?url=${encodeURIComponent(gv)}`);
    expect(cloudRelayMediaUrl(gv)).toContain('/media?url=');
    expect(cloudRelayMediaUrl(gv)).toContain(`client=${encodeURIComponent(CLOUD_RELAY_CLIENT)}`);
    expect(cloudRelayUrl('https://relay.example/proxy?url=x')).toBe('');
    expect(cloudRelayUrl('https://evil.example/')).toBe('');
  });
});

describe('mhFetch attraverso il relay cloud', () => {
  it('instrada le API YouTube con marker e alias degli header proibiti', async () => {
    const storage = setupBrowser();
    storage.setItem(CLOUD_RELAY_KEY, 'https://relay.example');
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { mhFetch } = await import('../src/renderer/src/direct');
    const target = 'https://www.youtube.com/youtubei/v1/search';
    await mhFetch(target, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://www.youtube.com',
        referer: 'https://www.youtube.com/',
        'user-agent': 'Mozilla/5.0 Test',
        'x-goog-visitor-id': 'visitor-1',
        cookie: 'secret=1',
      },
      body: '{}',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://relay.example/proxy?url=${encodeURIComponent(target)}`);
    const h = new Headers(init.headers);
    expect(h.get('x-oplay-client')).toBe(CLOUD_RELAY_CLIENT);
    expect(h.get('x-mh-origin')).toBe('https://www.youtube.com');
    expect(h.get('x-mh-referer')).toBe('https://www.youtube.com/');
    expect(h.get('x-mh-user-agent')).toBe('Mozilla/5.0 Test');
    expect(h.get('x-goog-visitor-id')).toBe('visitor-1');
    expect(h.get('cookie')).toBeNull();
    expect(init.method).toBe('POST');
  });

  it('usa il canale media per googlevideo e lascia diretti gli host fuori allowlist', async () => {
    const storage = setupBrowser();
    storage.setItem(CLOUD_RELAY_KEY, 'https://relay.example');
    const fetchMock = vi.fn(async () => new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { mhFetch } = await import('../src/renderer/src/direct');
    const gv = 'https://rr1---sn-a.googlevideo.com/videoplayback?x=1';
    await mhFetch(gv, { headers: { Range: 'bytes=0-1' } });
    expect((fetchMock.mock.calls[0] as unknown as [string])[0])
      .toBe(`https://relay.example/media?url=${encodeURIComponent(gv)}`);

    await mhFetch('https://github.com/musalova/oplay/releases/latest/download/app-update.json');
    expect((fetchMock.mock.calls[1] as unknown as [string])[0])
      .toBe('https://github.com/musalova/oplay/releases/latest/download/app-update.json');
  });

  it('su desktop Electron (window.masterhype) va DIRETTA: niente relay — gli URL googlevideo restano IP-bound al PC', async () => {
    const storage = setupBrowser();
    storage.setItem(CLOUD_RELAY_KEY, 'https://relay.example');
    (window as unknown as { masterhype?: object }).masterhype = { fakePreload: true };
    const fetchMock = vi.fn(async () => new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { mhFetch, desktopElectron } = await import('../src/renderer/src/direct');
    expect(desktopElectron()).toBe(true);
    const yt = 'https://www.youtube.com/youtubei/v1/search';
    await mhFetch(yt, { method: 'POST', body: '{}' });
    // URL originale, nessun passaggio dal relay: la risoluzione esce dall'IP
    // dell'utente e lo stream googlevideo è suonabile diretto dall'<audio>.
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe(yt);
  });

  it('su desktop ripiega sul relay solo se la diretta viene bloccata (TypeError CORS/rete)', async () => {
    const storage = setupBrowser();
    storage.setItem(CLOUD_RELAY_KEY, 'https://relay.example');
    (window as unknown as { masterhype?: object }).masterhype = { fakePreload: true };
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls++;
      if (calls === 1) throw new TypeError('Failed to fetch');
      return new Response('ok', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const { mhFetch } = await import('../src/renderer/src/direct');
    const yt = 'https://www.youtube.com/youtubei/v1/search';
    const r = await mhFetch(yt, { method: 'POST', body: '{}' });
    expect(r.status).toBe(200);
    expect((fetchMock.mock.calls[1] as unknown as [string])[0])
      .toBe(`https://relay.example/proxy?url=${encodeURIComponent(yt)}`);
  });
});

describe('asset statici e service worker del relay', () => {
  it('la configurazione Wrangler serve la PWA e instrada solo API/media al worker', () => {
    const cfg = readFileSync(new URL('../cloud/relay/wrangler.jsonc', import.meta.url), 'utf8');
    expect(cfg).toContain('"directory": "./public"');
    expect(cfg).toContain('"not_found_handling": "single-page-application"');
    expect(cfg).toContain('"/proxy"');
    expect(cfg).toContain('"/media"');
    expect(cfg).toContain('"name": "API_RATE"');
    expect(cfg).toContain('"name": "MEDIA_RATE"');
    expect(cfg).toContain('"/install/*"');
    expect(cfg).toContain('"/admin"');
    expect(cfg).toContain('"binding": "INSTALL_DB"');
    expect(cfg).toContain('"RELAY_ENROLLMENT_MODE": "invite"');
  });

  it('il service worker non mette in cache le chiamate proxy/media', () => {
    const sw = readFileSync(new URL('../src/renderer/public/sw.js', import.meta.url), 'utf8');
    expect(sw).toContain("u.pathname === '/proxy'");
    expect(sw).toContain("u.pathname === '/media'");
    expect(sw).toContain("u.pathname.startsWith('/install/')");
    expect(sw).toContain("u.pathname === '/admin'");
  });

  it('il service worker bypassa le pagine statiche e non le cache come shell', () => {
    const sw = readFileSync(new URL('../src/renderer/public/sw.js', import.meta.url), 'utf8');
    // /download, /guida e /dl sono pagine/redirect del relay, NON la SPA:
    // intercettarle le nasconderebbe e cacharle come index.html avvelenerebbe
    // il boot offline dell'app (regressione trovata in audit browser reale).
    expect(sw).toContain("u.pathname.startsWith('/download')");
    expect(sw).toContain("u.pathname.startsWith('/guida')");
    expect(sw).toContain("u.pathname.startsWith('/dl')");
    expect(sw).toContain('res.ok && isShell');
  });

  it('la configurazione pubblica del relay è un URL valido o vuoto in attesa del deploy', () => {
    const cfg = JSON.parse(readFileSync(new URL('../src/shared/cloud-relay.json', import.meta.url), 'utf8')) as { url?: unknown };
    expect(cfg.url === '' || normalizeCloudRelay(cfg.url)).toBeTruthy();
  });
});

describe('token per installazione vero lato client', () => {
  it('nessun segreto statico: URL media senza credenziale lunga in query', async () => {
    const storage = setupBrowser();
    storage.setItem(CLOUD_RELAY_KEY, 'https://relay.example');
    const gv = 'https://rr1---sn-a.googlevideo.com/videoplayback?x=1';
    expect(cloudRelayMediaUrl(gv)).not.toContain('install_token');
    expect(cloudRelayMediaUrl(gv)).not.toContain('media_ticket');
    // Senza identità/invito mhFetch prosegue in dual-mode anonimo e non
    // manda header token (il relay online pre-token resta compatibile).
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('sessionStorage', mkStorage());
    vi.stubGlobal('indexedDB', { open: () => { throw new Error('no idb'); } });
    const { mhFetch } = await import('../src/renderer/src/direct');
    const res = await mhFetch('https://www.youtube.com/youtubei/v1/search', { method: 'POST', body: '{}' });
    expect(res.status).toBe(200);
    const init = (fetchMock.mock.calls.at(-1) as unknown as [string, RequestInit])[1];
    expect(new Headers(init.headers).get('x-oplay-install-token')).toBeNull();
  });

  it('relay pre-token (404 su /install): cache negativa e dual-mode senza insistere', async () => {
    const storage = setupBrowser();
    storage.setItem(CLOUD_RELAY_KEY, 'https://relay.example');
    vi.stubGlobal('sessionStorage', mkStorage());
    vi.stubGlobal('indexedDB', { open: () => { throw new Error('no idb'); } });
    const fetchMock = vi.fn(async (url: string) => (
      String(url).includes('/install/')
        ? new Response('not found', { status: 404 })
        : new Response('{}', { status: 200 })
    ));
    vi.stubGlobal('fetch', fetchMock);
    const identity = await import('../src/renderer/src/relayIdentity');
    identity.setInviteCode('opinv_codice-di-test');
    expect(await identity.ensureRelayAccessToken()).toBe('');
    expect(identity.relayIdentityStatus()).toBe('unavailable');
    const callsAfterFirst = fetchMock.mock.calls.length;
    expect(await identity.ensureRelayAccessToken()).toBe('');
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirst);
  });
});
