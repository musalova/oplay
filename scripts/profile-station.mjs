// Profiling reale della generazione stazioni: istanza isolata con MH_AUDIT_TAGS,
// copia il db vero per avere cache e gusti caldi. NON tocca il server in esecuzione.
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, cpSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const electronBin = join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const userDir = mkdtempSync(join(tmpdir(), 'mh-prof-'));
// copia il db vero: cache vid/artist calde, gusti reali
mkdirSync(join(userDir, 'data'), { recursive: true });
for (const f of ['masterhype.db','masterhype.db-wal','masterhype.db-shm']) {
  try { cpSync(join(process.env.APPDATA, 'oplay', 'data', f), join(userDir, 'data', f)); } catch {}
}
try { cpSync(join(process.env.APPDATA, 'oplay', 'settings.json'), join(userDir, 'settings.json')); } catch {}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
env.MH_AUDIT_TAGS = '1';
const proc = spawn(electronBin, [join(root, 'out', 'main', 'index.js'), '--remote-debugging-port=9225', `--user-data-dir=${userDir}`], { env });
proc.stdout.on('data', (d) => { const s = String(d); if (s.includes('[station:') || s.includes('[resolve]')) process.stdout.write(s); });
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
console.log(`--- generazione "${st}" (db copiato, cache calde)`);
const t0 = Date.now();
const r = await ev(`window.masterhype.rec.station('${st}').then(x=>x.length).catch(e=>'ERR '+String(e).slice(0,80))`);
console.log(`TOTALE: ${((Date.now()-t0)/1000).toFixed(1)}s -> ${r} tracce`);
proc.kill();
process.exit(0);
