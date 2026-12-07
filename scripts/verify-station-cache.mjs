// Verifica cache scalette server-side: 1a generazione lenta, 2a istantanea,
// rigenera istantaneo se la cache è una generazione diversa.
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, cpSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const electronBin = join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const userDir = mkdtempSync(join(tmpdir(), 'mh-vsc-'));
mkdirSync(join(userDir, 'data'), { recursive: true });
for (const f of ['masterhype.db','masterhype.db-wal','masterhype.db-shm']) {
  try { cpSync(join(process.env.APPDATA, 'oplay', 'data', f), join(userDir, 'data', f)); } catch {}
}
try { cpSync(join(process.env.APPDATA, 'oplay', 'settings.json'), join(userDir, 'settings.json')); } catch {}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const proc = spawn(electronBin, [join(root, 'out', 'main', 'index.js'), '--remote-debugging-port=9225', `--user-data-dir=${userDir}`], { env });
proc.stderr.on('data', () => {});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitCdp() {
  for (let i = 0; i < 90; i++) {
    try {
      const pages = await (await fetch('http://127.0.0.1:9225/json')).json();
      const page = pages.find((p) => p.type === 'page');
      if (page) return page;
    } catch { }
    await sleep(500);
  }
  throw new Error('CDP non raggiungibile');
}
const page = await waitCdp();
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let msgId = 0; const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const ev = (expr) => new Promise((res) => {
  const id = ++msgId;
  pend.set(id, (m) => res(m.result?.result?.value));
  ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true, awaitPromise: true } }));
});
await sleep(2500);

const st = process.argv[2] ?? 'rock';
console.log('--- 1a generazione (fredda, scrive cache)');
let t0 = Date.now();
const r1 = await ev(`window.masterhype.rec.station('${st}').then(x=>x.length).catch(e=>'ERR '+String(e).slice(0,60))`);
console.log(`1a: ${((Date.now()-t0)/1000).toFixed(1)}s -> ${r1} tracce`);
console.log('--- 2a apertura (cache: dev\'essere istantanea)');
t0 = Date.now();
const r2 = await ev(`window.masterhype.rec.station('${st}').then(x=>x.length)`);
console.log(`2a: ${((Date.now()-t0)/1000).toFixed(2)}s -> ${r2} tracce`);
console.log('--- rigenera con prev=cache (atteso: calcolo fresco lento la 1a volta)');
t0 = Date.now();
const r3 = await ev(`window.masterhype.rec.station('${st}', await window.masterhype.rec.station('${st}')).then(x=>x.length)`);
console.log(`rigenera: ${((Date.now()-t0)/1000).toFixed(1)}s -> ${r3} tracce`);
console.log('--- rigenera di nuovo (ora la cache e\' diversa: dev\'essere istantaneo)');
t0 = Date.now();
const r4 = await ev(`window.masterhype.rec.station('${st}', await window.masterhype.rec.station('${st}')).then(x=>x.length)`);
console.log(`rigenera 2: ${((Date.now()-t0)/1000).toFixed(2)}s -> ${r4} tracce`);
proc.kill();
process.exit(0);
