// Test rotazione REALISTICO: apre la stazione, attende che la rigenerazione
// in background COMPLETI (polling sul DB), poi preme rigenera e misura.
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, cpSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const electronBin = join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const userDir = mkdtempSync(join(tmpdir(), 'mh-rot-'));
mkdirSync(join(userDir, 'data'), { recursive: true });
for (const f of ['masterhype.db', 'masterhype.db-wal', 'masterhype.db-shm']) {
  try { cpSync(join(process.env.APPDATA, 'oplay', 'data', f), join(userDir, 'data', f)); } catch {}
}
try { cpSync(join(process.env.APPDATA, 'oplay', 'settings.json'), join(userDir, 'settings.json')); } catch {}
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const port = 9228;
const proc = spawn(electronBin, [join(root, 'out', 'main', 'index.js'), `--remote-debugging-port=${port}`, `--user-data-dir=${userDir}`], { env, stdio: 'ignore' });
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
await sleep(3500);

const cacheOf = () => {
  try {
    const db = new DatabaseSync(join(userDir, 'data', 'masterhype.db'), { readOnly: true });
    const row = db.prepare('SELECT tracks_json, generated_at FROM station_cache WHERE station_id=?').get('techno');
    db.close();
    if (!row) return null;
    const parsed = JSON.parse(row.tracks_json);
    const tracks = Array.isArray(parsed) ? parsed : parsed.tracks;
    return { n: tracks.length, at: row.generated_at, keys: tracks.map((t) => `${t.artist}|${t.title}`.toLowerCase()) };
  } catch { return null; }
};

const c0 = cacheOf();
console.log(`cache iniziale: ${c0 ? `${c0.n} brani, età ${((Date.now() - c0.at) / 60000) | 0}min` : 'assente'}`);

// 1) apertura — cache hit istantaneo + avvio refresh in background
const t0 = Date.now();
const g1 = await ev(`window.__mhApi().rec.station('techno')`);
console.log(`apertura: ${g1?.length ?? 0} brani in ${Date.now() - t0}ms`);

// 2) attendo il completamento della generazione in background (max 120s)
console.log('attendo la rigenerazione in background…');
let c1 = c0;
for (let i = 0; i < 60; i++) {
  await sleep(2000);
  const cur = cacheOf();
  if (cur && (!c0 || cur.at !== c0.at)) { c1 = cur; break; }
  if (i === 59) c1 = cur;
}
if (!c1 || (c0 && c1.at === c0.at)) {
  console.log('✗ la rigenerazione in background NON ha completato in 120s — il meccanismo non può ruotare');
} else {
  const fresh = c1.keys.filter((k) => !c0?.keys.includes(k)).length;
  console.log(`✓ background completato in cache: ${c1.n} brani, ${fresh}/${c1.n} diversi dalla scaletta precedente`);
  // 3) rigenera come farebbe l'utente dopo qualche minuto
  const prev = (g1 ?? []).map((t) => ({ videoId: t.videoId, artist: t.artist, title: t.title }));
  const t1 = Date.now();
  const g2 = await ev(`window.__mhApi().rec.station('techno', ${JSON.stringify(prev)})`);
  const ms = Date.now() - t1;
  const k1 = new Set((g1 ?? []).map((t) => `${t.artist}|${t.title}`.toLowerCase()));
  const k2 = new Set((g2 ?? []).map((t) => `${t.artist}|${t.title}`.toLowerCase()));
  const overlap = [...k1].filter((k) => k2.has(k)).length;
  console.log(`rigenera: ${g2?.length ?? 0} brani in ${ms}ms — sovrapposizione ${overlap}/${k1.size} — rotazione ${100 - Math.round(100 * overlap / (k1.size || 1))}%`);
  const long = (g2 ?? []).filter((t) => (t.durationS ?? 0) > 1500);
  if (long.length) console.log(`⚠ lunghi: ${long.map((t) => `${t.artist} — ${t.title} (${Math.round(t.durationS / 60)}min)`).join(' | ')}`);
  console.log('  campione:', (g2 ?? []).slice(0, 6).map((t) => `${t.artist} — ${t.title}`).join(' · '));
}
proc.kill();
process.exit(0);
