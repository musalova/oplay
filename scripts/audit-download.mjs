// Audit end-to-end del download diretto PoToken (0.7.7+): enqueue reale su
// user-data-dir isolato, attesa completamento, verifica file/tag/durata.
// ERMETICO: il libraryDir nelle impostazioni copiate è deviato in una temp
// dir — la libreria reale non viene mai toccata. Distruzione catena:
//   renderer risolve l'URL (PoToken) → main scarica chunk paralleli → ffmpeg
//   → tag/cover → done. Se il diretto fallisce ma yt-dlp salva il job = WARN
//   (il fallback funziona ma la catena nuova è regressa). Uso:
//   node scripts/audit-download.mjs
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, cpSync, mkdirSync, existsSync, statSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const electronBin = join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const userDir = mkdtempSync(join(tmpdir(), 'mh-dlaudit-'));
const libDir = mkdtempSync(join(tmpdir(), 'mh-dlaudit-lib-'));
mkdirSync(join(userDir, 'data'), { recursive: true });
for (const f of ['masterhype.db', 'masterhype.db-wal', 'masterhype.db-shm']) {
  try { cpSync(join(process.env.APPDATA, 'oplay', 'data', f), join(userDir, 'data', f)); } catch {}
}
try {
  const src = join(process.env.APPDATA, 'oplay', 'settings.json');
  const s = JSON.parse(readFileSync(src, 'utf-8'));
  s.libraryDir = libDir; // deviazione ermetica: i file di prova non inquinano la libreria
  writeFileSync(join(userDir, 'settings.json'), JSON.stringify(s));
} catch {}
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const port = 9251;
const proc = spawn(electronBin, [join(root, 'out', 'main', 'index.js'), `--remote-debugging-port=${port}`, `--user-data-dir=${userDir}`], { env, stdio: 'pipe' });
let mainLog = '';
proc.stdout?.on('data', (d) => { mainLog += String(d); });
proc.stderr?.on('data', (d) => { mainLog += String(d); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let page;
for (let i = 0; i < 90 && !page; i++) {
  try {
    const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    page = pages.find((x) => x.type === 'page');
  } catch {}
  if (!page) await sleep(500);
}
if (!page) { console.log('FAIL: renderer non raggiungibile'); proc.kill(); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let msgId = 0; const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const ev = (expr) => new Promise((res) => {
  const id = ++msgId;
  pend.set(id, (m) => res(m.result?.result?.value));
  ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true, awaitPromise: true } }));
});
await sleep(5000);

let pass = 0, warn = 0, fail = 0;
const check = (ok, label, isWarn = false) => {
  if (ok) { pass++; console.log(`  PASS ${label}`); }
  else if (isWarn) { warn++; console.log(`  WARN ${label}`); }
  else { fail++; console.log(`  FAIL ${label}`); }
};

// Video stabile e longevo; la traccia non deve essere in libreria reale.
const track = { videoId: '60ItHLz5WEA', artist: 'Rick Astley', title: 'Never Gonna Give You Up' };
console.log('audit download diretto — enqueue…');
const job = await ev(`window.__mhApi().downloads.enqueue(${JSON.stringify(track)})`);
check(!!job?.id, 'job accodato');
const t0 = Date.now();
let final = null, dlMs = 0, convAt = 0;
for (let i = 0; i < 120; i++) {
  await sleep(2000);
  const jobs = await ev('window.__mhApi().downloads.list()');
  const j = (jobs ?? []).find((x) => x.id === job?.id);
  if (j?.status === 'converting' && !convAt) { convAt = Date.now(); dlMs = convAt - t0; }
  if (j?.status === 'done' || j?.status === 'error') { final = j; break; }
}
if (!final) {
  check(false, 'job mai terminato in 4min');
} else {
  check(final.status === 'done', `completamento (${final.error ?? final.status})`);
  const fellBack = mainLog.includes('[dl] diretto fallito');
  check(!fellBack, fellBack ? 'percorso DIRETTO fallito — salvato dal fallback yt-dlp' : 'percorso diretto PoToken (nessun fallback)', true);
  if (final.filePath && existsSync(final.filePath)) {
    const sz = statSync(final.filePath).size;
    check(sz > 2 * 1024 * 1024, `dimensione sensata (${Math.round(sz / 1024)} KB)`);
    const head = readFileSync(final.filePath).subarray(0, 3).toString();
    check(head === 'ID3', 'tag ID3 presenti');
    try {
      const probe = execFileSync(join(root, 'resources', 'bin', 'ffprobe.exe'), ['-v', 'quiet', '-show_entries', 'format=duration', '-of', 'csv=p=0', final.filePath]).toString().trim();
      const dur = Number(probe);
      check(dur > 150 && dur < 260, `durata coerente (${Math.round(dur)}s — il brano è ~213s)`);
    } catch { check(false, 'ffprobe non legge il file (MP3 corrotto?)'); }
  } else if (final.status === 'done') {
    check(false, 'file mancante su disco nonostante done');
  }
  if (dlMs) console.log(`  info: fase download ${Math.round(dlMs / 1000)}s, totale ${Math.round((Date.now() - t0) / 1000)}s`);
}
console.log(`\n${pass} pass, ${warn} warn, ${fail} fail`);
proc.kill();
try { rmSync(userDir, { recursive: true, force: true }); } catch {}
try { rmSync(libDir, { recursive: true, force: true }); } catch {}
process.exit(fail ? 1 : 0);
