// Verifica end-to-end del percorso GENTLE (0.7.11): cache stantia -> refresh
// in background -> risoluzione seriale cadenzata -> cache riscritta fresca.
// Il percorso foreground degli audit non lo esercita: e' l'unica prova che
// la riparazione delle stazioni morte funziona davvero.
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { launchElectron, sleep } from './cdp.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const userDir = mkdtempSync(join(tmpdir(), 'mh-gentle-'));
const { proc, cdp } = await launchElectron({
  root, userDataDir: userDir, stdio: 'pipe',
  env: { MH_AUDIT_TAGS: '1' },
});
// timestamp di arrivo per ogni riga: la cadenza si misura dal log
const lines = [];
const stamp = (prefix) => (chunk) => {
  for (const l of chunk.toString().split('\n')) {
    if (!l.trim()) continue;
    lines.push({ t: Date.now(), l: prefix + l });
  }
};
proc.stdout?.on('data', stamp(''));
proc.stderr?.on('data', stamp('ERR:'));
const t0boot = Date.now();
await sleep(3500);
const ev = cdp.evOrUndefined;

// seed gusti minimo per non partire a freddo
await ev(`(async () => {
  const api = window.__mhApi();
  await api.library.tasteSeed(['HUGEL', 'Fisher', 'ANOTR', 'Chris Lake']);
  return true;
})()`);
await sleep(800);

// scrivo una cache techno STANTIA (2 ore fa) direttamente nel DB isolato
const dbPath = join(userDir, 'data', 'masterhype.db');
const fake = Array.from({ length: 12 }, (_, i) => ({
  artist: 'Stale Artist ' + i, title: 'Stale Song ' + i, videoId: 'stale' + i, durationS: 200,
}));
{
  const db = new DatabaseSync(dbPath);
  db.prepare('INSERT OR REPLACE INTO station_cache (user_id, station_id, tracks_json, generated_at) VALUES (?,?,?,?)')
    .run(1, 'techno', JSON.stringify({ v: 1, tracks: fake, hist: [] }), Date.now() - 2 * 3600_000);
  db.close();
}
// Il suggest della Home al boot fa burst di risoluzioni foreground (atteso):
// aprire la stazione mentre infuria contaminerebbe la misura della cadenza.
// Si attende il silenzio: 12s senza righe [resolve] = boot noise esaurito.
console.log('attesa che il rumore di boot si esaurisca…');
for (;;) {
  const lastResolve = Math.max(0, ...lines.filter((x) => x.l.includes('[resolve]')).map((x) => x.t));
  if (lastResolve && Date.now() - lastResolve > 12_000) break;
  if (!lastResolve && Date.now() - t0boot > 60_000) break; // mai partito? procedo comunque dopo 60s
  await sleep(4000);
}
console.log('silenzio raggiunto — cache stantia seedata, apertura stazione…');
const t0 = Date.now();
const first = await ev(`window.__mhApi().rec.station('techno')`);
const serveMs = Date.now() - t0;
console.log(`prima risposta in ${serveMs}ms con ${first?.length ?? 0} brani`);
const staleServed = (first ?? []).some((t) => /Stale Artist/.test(t.artist ?? ''));
console.log('serve la cache stantia subito:', staleServed ? 'SI (corretto)' : 'NO — atteso stale, problema!');

// attesa rigenerazione gentle: osservo il log fino a [cache-write] techno
console.log('attesa rigenerazione in background (gentle: 2-5 minuti attesi)…');
const deadline = Date.now() + 8 * 60_000;
let writeLine = null;
while (Date.now() < deadline) {
  writeLine = lines.find((x) => x.l.includes('[cache-write] techno'));
  if (writeLine) break;
  await sleep(5000);
}
if (!writeLine) {
  console.log('FAIL: nessun cache-write entro 8 minuti — il percorso gentle e\' rotto');
  console.log('ultime righe log:', lines.slice(-12).map((x) => x.l).join('\n'));
  process.exit(1);
}
const totalS = (writeLine.t - t0) / 1000;
console.log(`cache riscritta dopo ${totalS.toFixed(0)}s dall'apertura`);

// analisi cadenza: gli item [resolve] devono essere SERIALI e cadenzati
const resolveLines = lines.filter((x) => x.t >= t0 && /\[resolve\] .+–.+: [\d.]+s (OK|vuoto|timeout|error)/.test(x.l));
const gaps = [];
for (let i = 1; i < resolveLines.length; i++) gaps.push((resolveLines[i].t - resolveLines[i - 1].t) / 1000);
const maxOverlap = Math.min(...gaps.length ? gaps : [0]);
console.log(`risoluzioni osservate: ${resolveLines.length}, gap minimo tra completamenti: ${maxOverlap.toFixed(1)}s`);
// in burst (conc. 4) i completamenti arrivano a grappoli da 4 con gap ~0;
// in gentle seriale ogni completamento dista almeno ~2s dal precedente
const burstClusters = gaps.filter((g) => g < 1).length;
console.log(`completamenti a distanza <1s (firma burst): ${burstClusters} su ${gaps.length}`);
const serialGaps = gaps.filter((g) => g >= 1.5).length;
console.log(`gap seriali >=1.5s: ${serialGaps} su ${gaps.length}`);
const gentleOk = resolveLines.length >= 3 && gaps.length > 0 && serialGaps >= gaps.length * 0.5;
console.log('cadenza GENTLE confermata:', gentleOk ? 'SI' : 'NO — sospetto burst');

// verifica DB: formato v1, freschezza, contenuto non stale
{
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const row = db.prepare("SELECT tracks_json, generated_at FROM station_cache WHERE station_id='techno'").get();
  const j = JSON.parse(row.tracks_json);
  const fresh = Date.now() - row.generated_at < 10 * 60_000;
  const noStale = !(j.tracks ?? []).some((t) => /Stale Artist/.test(t.artist ?? ''));
  console.log(`DB: formato v${j.v ?? 'legacy'}, hist=${(j.hist ?? []).length}, brani=${(j.tracks ?? []).length}, fresca=${fresh}, materiale nuovo=${noStale}`);
  console.log('esempio scaletta:', (j.tracks ?? []).slice(0, 5).map((t) => `${t.artist} – ${t.title}`).join(' · '));
  const pass = fresh && noStale && (j.tracks ?? []).length >= 8 && gentleOk;
  console.log(pass ? '\nGENTLE PATH VERIFICATO END-TO-END' : '\nVERIFICA FALLITA — vedi sopra');
  writeFileSync(join(tmpdir(), 'gentle-verify-result.txt'), lines.map((x) => `${new Date(x.t).toISOString()} ${x.l}`).join('\n'));
  process.exit(pass ? 0 : 1);
}
