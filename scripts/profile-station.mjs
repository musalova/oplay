// Profiling reale della generazione stazioni: istanza isolata con MH_AUDIT_TAGS,
// copia il db vero per avere cache e gusti caldi. NON tocca il server in esecuzione.
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, cpSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { launchElectron, sleep } from './cdp.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const userDir = mkdtempSync(join(tmpdir(), 'mh-prof-'));
// copia il db vero: cache vid/artist calde, gusti reali
mkdirSync(join(userDir, 'data'), { recursive: true });
for (const f of ['masterhype.db','masterhype.db-wal','masterhype.db-shm']) {
  try { cpSync(join(process.env.APPDATA, 'oplay', 'data', f), join(userDir, 'data', f)); } catch {}
}
try { cpSync(join(process.env.APPDATA, 'oplay', 'settings.json'), join(userDir, 'settings.json')); } catch {}

const { proc, cdp } = await launchElectron({ root, userDataDir: userDir, env: { MH_AUDIT_TAGS: '1' }, stdio: 'pipe' });
proc.stdout.on('data', (d) => { const s = String(d); if (s.includes('[station:') || s.includes('[resolve]')) process.stdout.write(s); });
const ev = cdp.evOrUndefined;
await sleep(2500);

const st = process.argv[2] ?? 'rock';
console.log(`--- generazione "${st}" (db copiato, cache calde)`);
const t0 = Date.now();
const r = await ev(`window.masterhype.rec.station('${st}').then(x=>x.length).catch(e=>'ERR '+String(e).slice(0,80))`);
console.log(`TOTALE: ${((Date.now()-t0)/1000).toFixed(1)}s -> ${r} tracce`);
cdp.close();
proc.kill();
process.exit(0);
