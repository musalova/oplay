// Fase 2.3: manifest audit completo + guardrail anti-boilerplate CDP.
// Prima il runner conosceva 6 audit su 30 e ogni audit copiava il proprio
// client WebSocket con porte fisse 92xx: questi test rendono entrambe le
// regressioni impossibili da reintrodurre in silenzio.
import { describe, it, expect, vi } from 'vitest';
import { readdirSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AUDITS, selectAudits } from '../scripts/audits-manifest.mjs';
import {
  sleep, freePort, createChecker, waitForEv,
  selectorExpression, textExpression, createCdpClient, withDebugFlag,
} from '../scripts/cdp.mjs';

const scriptsDir = join(import.meta.dirname, '..', 'scripts');
const auditFiles = readdirSync(scriptsDir).filter((f) => /^audit-.+\.mjs$/.test(f)).sort();

describe('manifest audit (scripts/audits-manifest.mjs)', () => {
  it('ogni scripts/audit-*.mjs è nel manifest, niente orfani né fantasmi', () => {
    expect(AUDITS.map((a) => a.file).sort()).toEqual(auditFiles);
    for (const a of AUDITS) expect(existsSync(join(scriptsDir, a.file)), a.file).toBe(true);
  });

  it('id unici, categorie valide, timeout sensati', () => {
    expect(new Set(AUDITS.map((a) => a.id)).size).toBe(AUDITS.length);
    for (const a of AUDITS) {
      expect(['core', 'full', 'manuale']).toContain(a.category);
      expect(a.timeoutMin).toBeGreaterThan(0);
      expect(a.file).toBe(`audit-${a.id}.mjs`);
    }
  });

  it('ogni audit manuale dichiara il motivo per cui è fuori dal gate', () => {
    for (const a of AUDITS.filter((x) => x.category === 'manuale')) {
      expect(a.reason?.trim().length, a.id).toBeGreaterThan(10);
    }
  });

  it('gate pre-release invariato: core e full sono quelli storici', () => {
    // Allargare il gate è una decisione esplicita (validazione sul PC),
    // non un effetto collaterale: se cambia, cambia anche questo test.
    expect(AUDITS.filter((a) => a.category === 'core').map((a) => a.id))
      .toEqual(['identity-migration', 'download', 'ghost-play', 'stations-v2']);
    expect(AUDITS.filter((a) => a.category === 'full').map((a) => a.id))
      .toEqual(['stream-lifetime', 'station-recycle']);
  });

  it('selectAudits: default core, --full core+full, --only anche manuali', () => {
    expect(selectAudits().list).toHaveLength(4);
    expect(selectAudits({ full: true }).list).toHaveLength(6);
    const manual = selectAudits({ only: ['apk-full', 'download'] });
    expect(manual.list.map((a) => a.id)).toEqual(['download', 'apk-full']);
    expect(manual.unknown).toEqual([]);
    expect(selectAudits({ only: ['non-esiste'] }).unknown).toEqual(['non-esiste']);
  });
});

describe('guardrail boilerplate CDP', () => {
  it('nessun audit ha un WebSocket proprio: solo scripts/cdp.mjs', () => {
    for (const f of readdirSync(scriptsDir).filter((x) => x.endsWith('.mjs'))) {
      if (f === 'cdp.mjs') continue;
      const src = readFileSync(join(scriptsDir, f), 'utf8');
      expect(src.includes('new WebSocket'), f).toBe(false);
    }
  });

  it('nessuna porta CDP fissa 92xx negli audit (dinamiche o target esterni)', () => {
    for (const f of auditFiles) {
      const src = readFileSync(join(scriptsDir, f), 'utf8');
      expect(/\b92\d\d\b/.test(src), f).toBe(false);
    }
  });
});

describe('libreria cdp.mjs (offline)', () => {
  it('freePort ritorna una porta bindabile', async () => {
    const port = await freePort();
    expect(port).toBeGreaterThan(0);
    await new Promise<void>((resolve, reject) => {
      const srv = createServer();
      srv.once('error', reject);
      srv.listen(port, '127.0.0.1', () => srv.close(() => resolve()));
    });
  });

  it('createChecker conta pass/fail', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const c = createChecker();
    c.check('a', true);
    c.check('b', false, 'dettaglio');
    c.pass('c');
    c.fail('d');
    expect([c.passed, c.failed, c.failures, c.ok]).toEqual([2, 2, 2, false]);
    log.mockRestore();
  });

  it('waitForEv: true appena truthy, false a timeout, errori ritentati', async () => {
    let calls = 0;
    const ev = async () => { calls++; if (calls < 3) throw new Error('navigazione'); return calls >= 4; };
    await expect(waitForEv(ev, 'x', { timeoutMs: 2000, intervalMs: 1 })).resolves.toBe(true);
    await expect(waitForEv(async () => false, 'x', { timeoutMs: 20, intervalMs: 1 })).resolves.toBe(false);
  });

  it('espressioni selector/testo con escaping JSON', () => {
    expect(selectorExpression('.a"b')).toContain('querySelector(".a\\"b")');
    expect(textExpression('ciao')).toContain('innerText.includes("ciao")');
  });

  it('withDebugFlag aggiunge mh-debug=1 solo a http(s)', () => {
    expect(withDebugFlag('http://127.0.0.1:1234/')).toBe('http://127.0.0.1:1234/?mh-debug=1');
    expect(withDebugFlag('http://127.0.0.1:1234/?token=x')).toContain('mh-debug=1');
    expect(withDebugFlag('about:blank')).toBe('about:blank');
    expect(withDebugFlag('non-un-url')).toBe('non-un-url');
  });

  it('sleep risolve', async () => {
    await expect(sleep(1)).resolves.toBeUndefined();
  });
});

// WebSocket finto: risponde a Runtime.evaluate in base all'espressione.
class FakeWs {
  listeners = new Map<string, ((e: { data: string }) => void)[]>();
  sent: { id: number; method: string; params: { expression?: string } }[] = [];
  addEventListener(type: string, fn: (e: { data: string }) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  emit(type: string, data: unknown) {
    for (const fn of this.listeners.get(type) ?? []) fn({ data: JSON.stringify(data) });
  }
  send(raw: string) {
    const msg = JSON.parse(raw);
    this.sent.push(msg);
    queueMicrotask(() => {
      if (msg.method === 'Page.captureScreenshot') {
        this.emit('message', { id: msg.id, result: { data: Buffer.from('png').toString('base64') } });
      } else if (msg.method === 'Runtime.evaluate') {
        const expr: string = msg.params.expression;
        if (expr.includes('boom')) {
          this.emit('message', {
            id: msg.id,
            result: { result: { type: 'undefined' }, exceptionDetails: { text: 'Uncaught', exception: { description: 'Error: boom' } } },
          });
        } else if (expr.includes('undef')) {
          this.emit('message', { id: msg.id, result: { result: { type: 'undefined' } } });
        } else {
          this.emit('message', { id: msg.id, result: { result: { type: 'number', value: 42 } } });
        }
      } else if (msg.method === 'Nope.nope') {
        this.emit('message', { id: msg.id, error: { message: 'metodo sconosciuto' } });
      }
      // altri metodi: nessuna risposta (per il test di timeout)
    });
  }
  close() { this.emit('close', {}); }
}

describe('createCdpClient con ws finto', () => {
  it('ev ritorna il valore e lancia con la descrizione su eccezione', async () => {
    const cdp = createCdpClient(new FakeWs());
    await expect(cdp.ev('1+1')).resolves.toBe(42);
    await expect(cdp.ev('boom()')).rejects.toThrow('Error: boom');
    await expect(cdp.ev('undef')).resolves.toBeUndefined();
  });

  it('evSoft replica la semantica storica ERR:/fallback', async () => {
    const cdp = createCdpClient(new FakeWs());
    await expect(cdp.evSoft('boom()')).resolves.toBe('ERR: Error: boom');
    await expect(cdp.evSoft('undef')).resolves.toContain('"type":"undefined"');
    await expect(cdp.evSoft('undef', { fallback: 'null' })).resolves.toBeNull();
    await expect(cdp.evSoft('undef', { fallback: 'undefined' })).resolves.toBeUndefined();
    await expect(cdp.evOrUndefined('boom()')).resolves.toBeUndefined();
  });

  it('send rigetta su errore CDP e su timeout', async () => {
    const cdp = createCdpClient(new FakeWs(), null, { defaultTimeoutMs: 30 });
    await expect(cdp.send('Nope.nope')).rejects.toThrow('metodo sconosciuto');
    await expect(cdp.send('Runtime.enable')).rejects.toThrow('CDP timeout');
  });

  it('logs/errors/warnings/exceptions raccolti dagli eventi', () => {
    const ws = new FakeWs();
    const cdp = createCdpClient(ws);
    ws.emit('message', { method: 'Log.entryAdded', params: { entry: { level: 'error', text: 'net fail' } } });
    ws.emit('message', { method: 'Log.entryAdded', params: { entry: { level: 'warning', text: 'slow' } } });
    ws.emit('message', { method: 'Runtime.consoleAPICalled', params: { type: 'error', args: [{ value: 'console boom' }] } });
    ws.emit('message', { method: 'Runtime.exceptionThrown', params: { exceptionDetails: { text: 'Uncaught', exception: { description: 'Error: x' } } } });
    expect(cdp.errors).toEqual(expect.arrayContaining(['error: net fail', 'error: console boom', 'EXCEPTION: Error: x']));
    expect(cdp.warnings).toEqual(['warning: slow']);
    expect(cdp.exceptions).toEqual(['Error: x']);
    expect(cdp.logs.length).toBe(4);
  });

  it('screenshot scrive il file PNG', async () => {
    const cdp = createCdpClient(new FakeWs());
    const path = join(tmpdir(), `oplay-cdp-test-${Date.now()}`, 'shot.png');
    await expect(cdp.screenshot(path)).resolves.toBe(path);
    expect(readFileSync(path).toString()).toBe('png');
    rmSync(join(path, '..'), { recursive: true, force: true });
  });
});
