// Smoke test E2E: avvia Electron con CDP, visita TUTTE le schermate,
// verifica che renderizzino contenuto e che la console sia pulita.
// Uso: node scripts/e2e.mjs   (richiede `npm run build` già fatto)

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createChecker, launchElectron, sleep } from './cdp.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const checker = createChecker();
// Niente userDataDir: smoke test sul profilo reale (come prima).
const { proc, cdp } = await launchElectron({ root });
const ev = cdp.evOrUndefined;
const errors = cdp.errors;
await sleep(2500); // boot + splash + primo render

const SCREENS = [
  ['home', 'Home|BUON|pomeriggio|sera|notte'],
  ['stations', 'stazion'],
  ['search', 'Cerca'],
  ['library', 'Libreria|brani'],
  ['playlists', 'playlist|Playlist'],
  ['cd', 'CD Builder|Masterizza'],
  ['trends', 'Trend'],
  ['downloads', 'Download|Scaricat'],
  ['settings', 'Impostazioni|Libreria'],
];

for (const [screen, re] of SCREENS) {
  await ev(`window.__app.getState().nav('${screen}')`);
  await sleep(1200);
  const body = await ev('document.body.innerText.slice(0, 4000)');
  const ok = new RegExp(re, 'i').test(body ?? '');
  checker.check(screen, ok);
}

// Verifica player: al boot non deve suonare da solo (coda ripristinata = pausa)
const playing = await ev('window.__app.getState().player.playing');
const audioPlaying = await ev('[...document.querySelectorAll("audio")].some(a => !a.paused)');
checker.check('no-autoplay', playing === false && audioPlaying === false, `store=${playing}, audio=${audioPlaying}`);

if (errors.length) { console.log(`\n${errors.length} errori console:`); errors.slice(0, 8).forEach((e) => console.log('  ' + e)); checker.fail('console pulita'); }

console.log(checker.failed === 0 ? '\nE2E: tutto verde' : `\nE2E: ${checker.failed} problemi`);
cdp.close();
proc.kill('SIGTERM');
setTimeout(() => process.exit(checker.failed === 0 ? 0 : 1), 800);
