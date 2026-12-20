// Audit riciclo stazioni (regressione del bug "rigenera = stesse canzoni
// rimescolate"): 5 rigenerazioni consecutive come farebbe l’utente, misura
// sovrapposizione cumulativa e profondità del pool. Uso: node scripts/
// audit-station-recycle.mjs [stationId] — esita 1 se il riciclo supera la soglia.
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, cpSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const electronBin = join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const userDir = mkdtempSync(join(tmpdir(), 'mh-mr-'));
mkdirSync(join(userDir, 'data'), { recursive: true });
for (const f of ['masterhype.db', 'masterhype.db-wal', 'masterhype.db-shm']) {
  try { cpSync(join(process.env.APPDATA, 'oplay', 'data', f), join(userDir, 'data', f)); } catch {}
}
try { cpSync(join(process.env.APPDATA, 'oplay', 'settings.json'), join(userDir, 'settings.json')); } catch {}
const env = { ...process.env, MH_AUDIT_TAGS: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const port = 9247;
const proc = spawn(electronBin, [join(root, 'out', 'main', 'index.js'), `--remote-debugging-port=${port}`, `--user-data-dir=${userDir}`], { env, stdio: 'pipe' });
let mainLog = '';
proc.stdout?.on('data', (d) => { mainLog += String(d); });
proc.stderr?.on('data', (d) => { mainLog += String(d); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const page = await (async () => {
  for (let i = 0; i < 90; i++) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const p = pages.find((x) => x.type === 'page');
      if (p) return p;
    } catch { }
    await sleep(500);
  }
  throw new Error('no cdp');
})();
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let msgId = 0; const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const ev = (expr) => new Promise((res) => {
  const id = ++msgId;
  pend.set(id, (m) => res(m.result?.result?.value));
  ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true, awaitPromise: true } }));
});
await sleep(4000);

const station = process.argv[2] ?? 'techno';
const key = (t) => `${t.artist}|${t.title}`.toLowerCase();
const gens = [];
for (let round = 0; round < 5; round++) {
  if (round > 0) await sleep(6000); // l'utente ascolta: il refresh in background completa
  const prev = gens.length ? gens[gens.length - 1].map((t) => ({ videoId: t.videoId, artist: t.artist, title: t.title })) : undefined;
  const t0 = Date.now();
  const g = await ev(`window.__mhApi().rec.station('${station}', ${JSON.stringify(prev ?? null)})`);
  const ms = Date.now() - t0;
  gens.push(g ?? []);
  const keys = new Set((g ?? []).map(key));
  console.log(`gen${round + 1}: ${g?.length ?? 0} brani in ${(ms / 1000).toFixed(1)}s`);
  if (round > 0) {
    const prevKeys = new Set(gens[round - 1].map(key));
    const overlap = [...keys].filter((k) => prevKeys.has(k)).length;
    console.log(`  overlap con gen${round}: ${overlap}/${keys.size}`);
  }
  // overlap cumulativo
  const allPrev = new Set(gens.slice(0, -1).flat().map(key));
  if (round > 0) {
    const reseen = [...keys].filter((k) => allPrev.has(k)).length;
    console.log(`  brani già visti in QUALSIASI gen precedente: ${reseen}/${keys.size} — freschi assoluti: ${keys.size - reseen}`);
  }
}
console.log('\nscaletta finale campione:', (gens[3] ?? []).slice(0, 8).map((t) => `${t.artist} — ${t.title}`).join(' · '));
// pool size dai log main
const poolLines = mainLog.split('\n').filter((l) => l.includes('cands=') || l.includes('resolve-done') || l.includes('pool-grezzo') || l.includes('seed-tag') || l.includes('wave') || l.includes('[prev]') || l.includes('[bg-gen]') || l.includes('[cache-write]'));
console.log('\npool (da log main):');
for (const l of poolLines.slice(-12)) console.log(' ', l.trim().slice(0, 140));
// Verdetto: nelle ultime due rigenerazioni i brani già visti devono essere
// una minoranza — oltre soglia il riciclo è tornato un bug.
const tailStats = [];
for (let round = 3; round < 5; round++) {
  const keys = new Set((gens[round] ?? []).map(key));
  const allPrev = new Set(gens.slice(0, round).flat().map(key));
  const reseen = [...keys].filter((k) => allPrev.has(k)).length;
  tailStats.push({ round: round + 1, total: keys.size, reseen });
}
const worst = Math.max(...tailStats.map((x) => x.total ? x.reseen / x.total : 1));
console.log(`
verdetto: peggiore riutilizzo cumulativo nelle ultime gen = ${Math.round(worst * 100)}%`);
if (worst > 0.5) { console.log('✗ FAIL — il riciclo è tornato sopra il 50%'); proc.kill(); process.exit(1); }
if (worst > 0.3) console.log('⚠ borderline — riciclo tra 30% e 50%');
else console.log('✓ PASS — rotazione vera');
proc.kill();
process.exit(0);
