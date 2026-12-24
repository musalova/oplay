// Verifica cache scalette server-side: 1a generazione lenta, 2a istantanea,
// rigenera istantaneo se la cache è una generazione diversa.
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, cpSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { launchElectron, sleep } from './cdp.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const userDir = mkdtempSync(join(tmpdir(), 'mh-vsc-'));
mkdirSync(join(userDir, 'data'), { recursive: true });
for (const f of ['masterhype.db','masterhype.db-wal','masterhype.db-shm']) {
  try { cpSync(join(process.env.APPDATA, 'oplay', 'data', f), join(userDir, 'data', f)); } catch {}
}
try { cpSync(join(process.env.APPDATA, 'oplay', 'settings.json'), join(userDir, 'settings.json')); } catch {}

const { proc, cdp } = await launchElectron({ root, userDataDir: userDir, stdio: 'pipe' });
const ev = cdp.evOrUndefined;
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
cdp.close();
proc.kill();
process.exit(0);
