// Audit e2e della migrazione identità MasterHype → OPLAY in sandbox isolata.
// NON tocca mai i dati veri: userData e cartella musica sono dentro un tempdir.
//
// Scenario simulato = utente tipo che aggiorna dalla versione MasterHype:
//   <sand>/ud/MasterHype/           userData vecchio (settings SENZA libraryDir
//      settings.json                esplicita + DB con un file_path dentro la
//      data/masterhype.db           vecchia cartella musica)
//   <sand>/music/MasterHype/Brano.mp3   la musica scaricata
//
// Si lancia l'app con --user-data-dir=<sand>/ud/OPLAY (target inesistente,
// come in produzione) e OPLAY_TEST_MUSIC_DIR=<sand>/music, poi si verifica:
//   · userData rinominato MasterHype → OPLAY (con DB e settings dentro)
//   · cartella musica rinominata MasterHype → OPLAY
//   · file_path nel DB riscritto al nuovo prefisso
//   · settings.libraryDir coerente
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const root = join(import.meta.dirname, '..');
const sand = mkdtempSync(join(tmpdir(), 'oplay-mig-'));
const udLegacy = join(sand, 'ud', 'MasterHype');
const udTarget = join(sand, 'ud', 'OPLAY');
const musicBase = join(sand, 'music');
const musicLegacy = join(musicBase, 'MasterHype');
const musicFresh = join(musicBase, 'OPLAY');

// --- fixture: l'installazione MasterHype pre-update ---
mkdirSync(join(udLegacy, 'data'), { recursive: true });
mkdirSync(musicLegacy, { recursive: true });
writeFileSync(join(musicLegacy, 'Brano.mp3'), 'mp3 finto');
writeFileSync(join(udLegacy, 'settings.json'), JSON.stringify({
  // NIENTE libraryDir: l'utente non l'ha mai personalizzata → migrazione attesa
  remoteEnabled: false, autostart: false, autoUpdateTools: false, autoUpdateApp: false,
}));
const db = new DatabaseSync(join(udLegacy, 'data', 'masterhype.db'));
db.exec(`CREATE TABLE tracks (
  id INTEGER PRIMARY KEY AUTOINCREMENT, video_id TEXT UNIQUE, title TEXT NOT NULL,
  artist TEXT NOT NULL, album TEXT, genre TEXT, year INTEGER, duration_s INTEGER,
  file_path TEXT NOT NULL, cover_path TEXT, play_count INTEGER DEFAULT 0,
  added_at INTEGER NOT NULL, deleted_at INTEGER)`);
db.prepare('INSERT INTO tracks (video_id,title,artist,file_path,added_at) VALUES (?,?,?,?,?)')
  .run('abc12345678', 'Brano', 'Artista', join(musicLegacy, 'Brano.mp3'), Date.now());
db.close();

const env = { ...process.env, OPLAY_TEST_MUSIC_DIR: musicBase };
delete env.ELECTRON_RUN_AS_NODE;
const proc = spawn(join(root, 'node_modules', 'electron', 'dist', 'electron.exe'), [
  join(root, 'out', 'main', 'index.js'), `--user-data-dir=${udTarget}`,
], { env, stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(9000); // boot completo: migrazione + init + rewrite
proc.kill('SIGTERM');
await sleep(500);
try { process.kill(proc.pid, 0) && proc.kill('SIGKILL'); } catch { /* già morto */ }

let failures = 0;
const check = (name, value, extra = '') => {
  console.log(`${value ? 'PASS' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`);
  if (!value) failures++;
};

check('userData rinominato: OPLAY esiste', existsSync(udTarget));
check('userData rinominato: MasterHype sparito', !existsSync(udLegacy));
check('settings.json sopravvissuto alla rinomina', existsSync(join(udTarget, 'settings.json')));
check('cartella musica rinominata: OPLAY esiste', existsSync(join(musicFresh, 'Brano.mp3')));
check('cartella musica rinominata: MasterHype sparita', !existsSync(musicLegacy));

if (existsSync(join(udTarget, 'data', 'masterhype.db'))) {
  const db2 = new DatabaseSync(join(udTarget, 'data', 'masterhype.db'));
  const row = db2.prepare('SELECT file_path FROM tracks LIMIT 1').get();
  db2.close();
  check('file_path riscritto al nuovo prefisso', row?.file_path === join(musicFresh, 'Brano.mp3'), row?.file_path);
} else {
  check('file_path riscritto al nuovo prefisso', false, 'DB non trovato in userData migrato');
}
if (existsSync(join(udTarget, 'settings.json'))) {
  const s = JSON.parse(readFileSync(join(udTarget, 'settings.json'), 'utf8'));
  check('libraryDir punta alla nuova cartella', s.libraryDir === undefined || s.libraryDir === musicFresh, s.libraryDir);
}

console.log(failures ? `\n${failures} controlli FALLITI` : '\nmigrazione e2e OK');
process.exit(failures ? 1 : 0);
