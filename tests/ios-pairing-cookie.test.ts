import { afterEach, describe, expect, it, vi } from 'vitest';
import { PAIR_COOKIE_NAME, decodePairCookie, encodePairCookie } from '../src/renderer/src/pairingCookie';

// Integrazione del cookie-ponte dentro remote.ts: qui non testiamo solo il
// codec, ma il momento esatto in cui la web app iOS si avvia con storage
// vuota e deve travasare il pairing copiato da Safari.

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => false, getPlatform: () => 'web' },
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

function mkDocument() {
  const rows = new Map<string, string>();
  return {
    hidden: false,
    addEventListener: () => {}, removeEventListener: () => {},
    get cookie() { return [...rows].map(([k, v]) => `${k}=${v}`).join('; '); },
    set cookie(v: string) {
      const [pair, ...attrs] = v.split(';').map((s) => s.trim());
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq), value = pair.slice(eq + 1);
      if (attrs.some((a) => /^max-age=0$/i.test(a))) rows.delete(name);
      else rows.set(name, value);
    },
    _rows: rows,
  };
}

function setupEnv(opts: { homeScreen: boolean; cookie?: string }) {
  const storage = mkStorage();
  const doc = mkDocument();
  if (opts.cookie) doc.cookie = `${PAIR_COOKIE_NAME}=${opts.cookie}; path=/`;
  const nav = {
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15',
    platform: 'iPhone', maxTouchPoints: 5, standalone: opts.homeScreen,
  };
  const loc = {
    protocol: 'http:', origin: 'http://192.168.1.20:48484', pathname: '/', search: '',
    reload: () => {},
  };
  const win = {
    navigator: nav, document: doc, location: loc,
    addEventListener: () => {}, removeEventListener: () => {},
    matchMedia: () => ({ matches: opts.homeScreen, addEventListener: () => {}, removeEventListener: () => {} }),
  };
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('navigator', nav);
  vi.stubGlobal('location', loc);
  vi.stubGlobal('history', { replaceState: () => {} });
  vi.stubGlobal('window', win);
  return { storage, doc };
}

async function importRemote() {
  vi.resetModules();
  return import('../src/renderer/src/remote');
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('remote.ts — adozione del pairing dal cookie iOS', () => {
  it('in Safari adotta la conf ma conserva il cookie per la futura icona Home', async () => {
    const raw = encodePairCookie({ base: 'http://192.168.1.20:48484', token: 'device-token', user: 4, devBound: true, pick: true });
    const { storage, doc } = setupEnv({ homeScreen: false, cookie: raw });
    const remote = await importRemote();
    expect(remote.hasRemoteConf()).toBe(true);
    expect(remote.remoteBase()).toBe('http://192.168.1.20:48484');
    expect(remote.myUserId()).toBe(4);
    expect(remote.needsProfilePick()).toBe(true);
    expect(JSON.parse(storage.getItem('mh-remote-conf')!)).toMatchObject({ token: 'device-token', user: 4, devBound: true });
    // In Safari NON si cancella: è la copia che iOS trasferirà all'icona.
    expect(doc.cookie).toContain(`${PAIR_COOKIE_NAME}=`);
  });

  it('nella web app installata adotta la conf e consuma il cookie copiato', async () => {
    const raw = encodePairCookie({ base: 'http://192.168.1.20:48484', token: 'device-token', user: 2, devBound: true, pick: false });
    const { storage, doc } = setupEnv({ homeScreen: true, cookie: raw });
    const remote = await importRemote();
    expect(remote.hasRemoteConf()).toBe(true);
    expect(remote.myUserId()).toBe(2);
    expect(remote.needsProfilePick()).toBe(false);
    expect(JSON.parse(storage.getItem('mh-remote-conf')!)).toMatchObject({ token: 'device-token', user: 2 });
    expect(doc.cookie).not.toContain(`${PAIR_COOKIE_NAME}=`);
  });

  it('saveRemoteConf scrive il ponte e clearRemoteConf lo revoca', async () => {
    const { doc } = setupEnv({ homeScreen: false });
    const remote = await importRemote();
    remote.saveRemoteConf('http://192.168.1.20:48484/', 'fresh-device-token', 5, true);
    const row = doc.cookie.split('; ').find((c) => c.startsWith(`${PAIR_COOKIE_NAME}=`));
    expect(row).toBeTruthy();
    expect(decodePairCookie(row!.slice(PAIR_COOKIE_NAME.length + 1))).toEqual({
      base: 'http://192.168.1.20:48484', token: 'fresh-device-token', user: 5, devBound: true, pick: false,
    });
    remote.clearRemoteConf();
    expect(doc.cookie).not.toContain(`${PAIR_COOKIE_NAME}=`);
  });

  it('anche la scelta senza PC passa dal cookie alla web app Home-screen', async () => {
    const { storage } = setupEnv({ homeScreen: true });
    document.cookie = 'mh-standalone=1; path=/';
    const remote = await importRemote();
    expect(remote.isStandalone()).toBe(true);
    expect(storage.getItem('mh-standalone')).toBe('1');
    expect(storage.getItem('mh-standalone-era')).toBe('1');
  });

  it('enterStandalone scrive il ponte e saveRemoteConf lo chiude', async () => {
    const { doc } = setupEnv({ homeScreen: false });
    const remote = await importRemote();
    remote.enterStandalone();
    expect(doc.cookie).toContain('mh-standalone=1');
    remote.saveRemoteConf('http://192.168.1.20:48484/', 'fresh-device-token', 3, true);
    expect(doc.cookie).not.toContain('mh-standalone=1');
  });
});
