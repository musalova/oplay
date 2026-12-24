// Audit manuale (rete vera) del selettore Originale/Italiano nella vista brano:
// avvia l'app buildata, mette in coda Bohemian Rhapsody, apre NowPlaying,
// attende il testo LRCLIB, attiva l'italiano e verifica che le righe cambino.
// NON è nella suite automatica: dipende da LRCLIB + Google Translate reali.
// Uso: node scripts/audit-lyr-translate.mjs   (richiede `npm run build`)

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createChecker, launchElectron, sleep } from './cdp.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// Profilo isolato: l'app installata può stare girando — niente conflitti
// di single-instance né scritture nel userData reale.
const userDir = join(process.env.TEMP ?? '.', `mh-lyrtr-audit-${Date.now()}`);
const { proc, cdp } = await launchElectron({ root, userDataDir: userDir });
const errors = cdp.errors;
// ev "soft" storico: 'ERR: ...' (descrizione tagliata a 300) su eccezione,
// undefined se l'espressione non ritorna valore.
const ev = (e) => cdp.evSoft(e, { fallback: 'undefined', errSlice: 300 });
await sleep(3500);
const checker = createChecker();
const check = (ok, label, extra = '') => checker.check(label, ok, extra);

// 1. Brano in riproduzione (l'audio può anche non partire: qui contano testo+UI)
await ev(`window.__app.getState().play({
  videoId: 'fJ9rUzIMcZQ', title: 'Bohemian Rhapsody', artist: 'Queen',
  thumbnail: '', durationS: 354,
})`);
await sleep(1500);

// 2. Apri la vista brano cliccando la copertina della player bar
await ev(`document.querySelector('.player-bar button[disabled]') ? null : null;
  [...document.querySelectorAll('.player-bar button')].find((b) => b.title?.includes('Video e testo'))?.click()
  ?? [...document.querySelectorAll('.player-bar [role="button"]')].at(-1)?.click()`);
await sleep(1000);
// innerText riflette il text-transform uppercase del CSS: match case-insensitive
const npVisible = await ev(`/testo/i.test(document.body.innerText) && /in coda/i.test(document.body.innerText)`);
check(npVisible === true, 'vista brano aperta (tab Testo/In coda)');

// 3. Attendi il testo LRCLIB (rete vera: budget 15s)
let lyrOk = false;
for (let i = 0; i < 15; i++) {
  const t = await ev(`document.body.innerText`);
  if (typeof t === 'string' && /real life|fantasy/i.test(t)) { lyrOk = true; break; }
  await sleep(1000);
}
check(lyrOk, 'testo originale LRCLIB caricato');

// 4. Il selettore deve essere visibile nel tab Testo
const selVisible = await ev(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Italiano')`);
check(selVisible === true, 'selettore Originale/Italiano visibile');

// 5. Attiva l'italiano e attendi la traduzione (rete vera: budget 15s)
await ev(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Italiano')?.click()`);
let trOk = false; let sample = '';
for (let i = 0; i < 15; i++) {
  const t = await ev(`document.body.innerText`);
  if (typeof t === 'string' && (/vita reale/i.test(t) || /fantasia/i.test(t))) {
    trOk = true;
    sample = /vita reale/i.test(t) ? '«vita reale» trovata' : '«fantasia» trovata';
    break;
  }
  await sleep(1000);
}
check(trOk, 'testo tradotto in italiano', sample);

// 6. La preferenza è persistita
const pref = await ev(`localStorage.getItem('mh-pref-lyr-lang')`);
check(pref === '"it"', 'preferenza lingua persistita', String(pref));

// 7. Screenshot per la verifica visiva
{
  const p = join(process.env.TEMP ?? '.', 'mh-lyr-translate.png');
  await cdp.screenshot(p);
  console.log('screenshot: ' + p);
}

if (errors.length) { console.log(`\n${errors.length} errori console:`); errors.slice(0, 5).forEach((e) => console.log('  ' + e)); }

console.log(checker.failed === 0 ? '\nAUDIT TRADUZIONE: tutto verde' : `\nAUDIT TRADUZIONE: ${checker.failed} problemi`);
cdp.close();
proc.kill('SIGTERM');
setTimeout(() => process.exit(checker.failed === 0 ? 0 : 1), 800);
