// Rigenera gli screenshot docs/screenshots/ con la UI corrente:
//  - phone-pairing.png: ConnectGate reale via Chrome headless sul server remoto
//    dell'istanza isolata (stessa UI del client telefono)
//  - phone-home.png / phone-stations.png: finestra Electron a viewport mobile
// Profilo REALE clonato (dati veri) + remotePort patchata a 48485 (48484 è
// dell'istanza installata). L'istanza muore con lo script.
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, cpSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { launchElectron, sleep } from './cdp.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'docs', 'screenshots');
const PORT = 48485;
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const udd = mkdtempSync(join(tmpdir(), 'mh-shots-'));
cpSync(join(process.env.APPDATA, 'MasterHype'), udd, { recursive: true });
const sPath = join(udd, 'settings.json');
const s = JSON.parse(readFileSync(sPath, 'utf8'));
s.remotePort = PORT;
s.remoteEnabled = true;
writeFileSync(sPath, JSON.stringify(s, null, 2));
const token = s.remoteToken;
if (!token) throw new Error('remoteToken assente nel profilo clonato');

const { proc, cdp } = await launchElectron({ root, userDataDir: udd, stdio: 'pipe' });

// attende server remoto: basta UNA risposta HTTP qualsiasi (401 = su, ECONNREFUSED = giù)
let remoteUp = false;
for (let i = 0; i < 90 && !remoteUp; i++) {
  try { await fetch(`http://127.0.0.1:${PORT}/api/info`); remoteUp = true; } catch {}
  await sleep(500);
}
if (!remoteUp) throw new Error('server remoto isolato mai su');

// 1) ConnectGate via Chrome headless (client remoto senza token)
const r = spawnSync(CHROME, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars',
  '--window-size=390,844', '--virtual-time-budget=12000',
  `--screenshot=${join(outDir, 'phone-pairing.png')}`,
  `http://127.0.0.1:${PORT}/`,
], { stdio: 'pipe' });
console.log('phone-pairing:', r.status === 0 ? 'ok' : 'FALLITO ' + r.stderr?.toString().slice(0, 200));

// 2-3) app autenticata nella finestra Electron a viewport mobile
const { send } = cdp;
const ev = cdp.evOrUndefined;
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await sleep(1500);
const shot = async (name) => {
  await cdp.screenshot(join(outDir, name));
  console.log(name, 'salvato');
};
// chiudi la card "Novità" (mostra la versione del binario dev, non quella app)
await ev(`[...document.querySelectorAll('button')].find(b => /Perfetto/i.test(b.textContent))?.click()`);
await sleep(500);
for (const [nav, file] of [['home', 'phone-home.png'], ['stations', 'phone-stations.png']]) {
  await ev(`window.__app?.getState().nav('${nav}')`);
  await sleep(1600);
  await shot(file);
}
cdp.close();
proc.kill('SIGTERM');
console.log('fatto');
setTimeout(() => process.exit(0), 500);
