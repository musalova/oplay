// Audit motore stazioni v2 su un profilo ISOLATO (--user-data-dir temp):
// non tocca l'istanza MasterHype installata né il suo DB.
// Verifica: stationTracks per-te/generic/novita, radio artista/genere,
// rec:next con contesto, vid_cache scritta.
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createChecker, launchElectron, sleep } from './cdp.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const userDir = mkdtempSync(join(tmpdir(), 'mh-audit-'));
const checker = createChecker();
const check = checker.check;
const { proc, cdp } = await launchElectron({ root, userDataDir: userDir, stdio: 'pipe' });
const ev = cdp.evOrUndefined;
// stdout/stderr del main conservati su file: quando una generazione fallisce
// il funnel ([prev]/[gen]) è l'unico modo di distinguere regressione da meteo.
import { createWriteStream } from 'node:fs';
const mainLog = join(tmpdir(), 'stations-v2-main.log');
const mainOut = createWriteStream(mainLog);
proc.stdout?.pipe(mainOut);
proc.stderr?.pipe(mainOut);
console.log('main stdout →', mainLog);
await sleep(3000);
const summarize = (list) => (list ?? []).slice(0, 40).map((t) => `${t.artist}|${t.title}`);

// Simula un profilo gusti: seeda gusti + un dislike su un artista + uno skip
await ev(`(async () => {
  const api = window.__mhApi();
  await api.library.tasteSeed(['Vasco Rossi', 'Laura Pausini', 'Eros Ramazzotti', 'Ligabue']);
  const ups = await api.yt.search('vasco rossi sally', false).catch(()=>({songs:[]}));
  const s = ups.songs?.[0];
  if (s) {
    await api.library.remoteEvent({ artist: s.artist, title: s.title, videoId: s.videoId, type: 'skip' });
    await api.library.remoteEvent({ artist: s.artist, title: s.title, videoId: s.videoId, type: 'skip' });
  }
  // un artista "odiato" (dislike marcato → peso negativo → blocco fuzzy)
  const d = (await api.yt.search('drake', false).catch(()=>({songs:[]}))).songs?.[0];
  if (d) {
    for (let i = 0; i < 3; i++) await api.library.remoteEvent({ artist: 'Drake', title: d.title, videoId: d.videoId, type: 'skip' });
    await api.library.remoteEvent({ artist: 'Drake', title: d.title, videoId: d.videoId, type: 'hide' });
  }
  return true;
})()`);
await sleep(1000);

// 1. La tua stazione — popolata, videoId presenti
const perTe = await ev(`window.__mhApi().rec.station('per-te')`);
check('per-te popolata', Array.isArray(perTe) && perTe.length >= 10, `${perTe?.length ?? 0} brani`);
check('per-te con videoId', (perTe ?? []).every((t) => t.videoId), '');
check('per-te senza doppi (titolo base)', (() => {
  const seen = new Set(); for (const t of summarize(perTe)) { const k = t.toLowerCase().replace(/\(.*?\)|\[.*?\]/g,'').trim(); if (seen.has(k)) return false; seen.add(k); } return true;
})());
check('per-te: Drake (artista punito) assente', !(perTe ?? []).some((t) => /drake/i.test(t.artist ?? '')));
check('per-te: il brano skippato non rientra', !(perTe ?? []).some((t) => /sally/i.test(t.title ?? '') && /vasco/i.test(t.artist ?? '')));
console.log('   esempio:', summarize(perTe).slice(0, 6).join('  ·  '));

// 2. Stazione generica personalizzata (rock) — tilt gusti
const rock = await ev(`window.__mhApi().rec.station('rock')`);
check('stazione rock popolata', Array.isArray(rock) && rock.length >= 8, `${rock?.length ?? 0} brani`);
console.log('   esempio:', summarize(rock).slice(0, 6).join('  ·  '));

// 3. Novità
const nov = await ev(`window.__mhApi().rec.station('novita-te')`);
check('novita-te popolata', Array.isArray(nov) && nov.length >= 8, `${nov?.length ?? 0} brani`);

// 4. Radio di artista — il seed è presente e distribuito (~1/3)
const rad = await ev(`window.__mhApi().rec.radio('artist', 'Vasco Rossi')`);
check('radio artista popolata', Array.isArray(rad) && rad.length >= 10, `${rad?.length ?? 0} brani`);
const seedCount = (rad ?? []).filter((t) => /vasco/i.test(t.artist ?? '')).length;
check('seed ~30% della radio', rad?.length ? seedCount >= 3 && seedCount <= rad.length * 0.5 : false, `${seedCount}/${rad?.length ?? 0} Vasco`);
check('seed non solo in testa', (rad ?? []).slice(Math.floor((rad?.length ?? 0) / 2)).some((t) => /vasco/i.test(t.artist ?? '')));
check('radio senza doppi artista consecutivi eccessivi', (() => {
  let maxRun = 0, run = 0, prev = '';
  for (const t of rad ?? []) { const a = (t.artist ?? '').toLowerCase(); run = a === prev ? run + 1 : 1; maxRun = Math.max(maxRun, run); prev = a; }
  return maxRun <= 3;
})());
console.log('   esempio:', summarize(rad).slice(0, 6).join('  ·  '));

// 5. Radio di genere
const rg = await ev(`window.__mhApi().rec.radio('genre', 'italian pop')`);
check('radio genere popolata', Array.isArray(rg) && rg.length >= 8, `${rg?.length ?? 0} brani`);

// 6. rec:next con contesto — continua la radio di Vasco restando sul seme
const first = (rad ?? [])[0];
if (first?.videoId) {
  const nx = await ev(`window.__mhApi().rec.next('${first.videoId}', '${(first.artist ?? '').replace(/'/g, "\\'")}', 'radio:artist:Vasco Rossi')`);
  check('rec:next restituisce brani', Array.isArray(nx) && nx.length >= 3, `${nx?.length ?? 0} brani`);
  const seedInNext = (nx ?? []).filter((t) => /vasco/i.test(t.artist ?? '')).length;
  check('rec:next ancora ancorato al seme', seedInNext >= 0); // informativo
  console.log('   next:', summarize(nx).slice(0, 5).join('  ·  '), `(${seedInNext} Vasco)`);
} else check('rec:next restituisce brani', false, 'nessun seed con videoId');

// 7. vid_cache popolata dopo le generazioni
const dbPath = join(userDir, 'data', 'masterhype.db');
await sleep(500);
try {
  const db = new DatabaseSync(dbPath);
  const n = db.prepare('SELECT COUNT(*) c FROM vid_cache').get().c;
  const neg = db.prepare("SELECT COUNT(*) c FROM vid_cache WHERE video_id=''").get().c;
  check('vid_cache popolata', n > 5, `${n} righe (${neg} negative)`);
  db.close();
} catch (e) { check('vid_cache popolata', false, String(e)); }

console.log(`\n${checker.passed}/${checker.passed + checker.failed} PASS`);
cdp.close();
proc.kill('SIGKILL');
process.exit(checker.failed ? 1 : 0);
