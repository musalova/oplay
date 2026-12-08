// Audit manuale (rete vera) del selettore Originale/Italiano nella vista brano:
// avvia l'app buildata, mette in coda Bohemian Rhapsody, apre NowPlaying,
// attende il testo LRCLIB, attiva l'italiano e verifica che le righe cambino.
// NON è nella suite automatica: dipende da LRCLIB + Google Translate reali.
// Uso: node scripts/audit-lyr-translate.mjs   (richiede `npm run build`)

import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync } from 'node:fs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const electronBin = join(root, 'node_modules', 'electron', 'dist', 'electron.exe');

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
// Profilo isolato: l'app installata può stare girando — niente conflitti
// di single-instance né scritture nel userData reale.
const userDir = join(process.env.TEMP ?? '.', `mh-lyrtr-audit-${Date.now()}`);
const proc = spawn(electronBin, [join(root, 'out', 'main', 'index.js'), '--remote-debugging-port=9224', `--user-data-dir=${userDir}`], { env });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitCdp() {
  for (let i = 0; i < 40; i++) {
    try {
      const pages = await (await fetch('http://127.0.0.1:9224/json')).json();
      const page = pages.find((p) => p.type === 'page');
      if (page) return page;
    } catch { /* non ancora su */ }
    await sleep(500);
  }
  throw new Error('CDP non raggiungibile');
}

const page = await waitCdp();
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

let id = 0; const pend = new Map(); const errors = [];
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); }
  if (d.method === 'Runtime.exceptionThrown') errors.push('EXCEPTION: ' + (d.params.exceptionDetails?.exception?.description ?? '').slice(0, 200));
  if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error')
    errors.push('console.error: ' + JSON.stringify(d.params.args.map((a) => a.value ?? a.description ?? '')).slice(0, 200));
};
const send = (method, params) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => {
  const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) return 'ERR: ' + (r.result.exceptionDetails.exception?.description ?? '').slice(0, 300);
  return r.result?.result?.value;
};

await send('Runtime.enable', {});
await sleep(3500);

let fail = 0;
const check = (ok, label, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ' — ' + extra : ''}`);
  if (!ok) fail++;
};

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
const shot = await send('Page.captureScreenshot', { format: 'png' });
if (shot.result?.data) {
  const p = join(process.env.TEMP ?? '.', 'mh-lyr-translate.png');
  writeFileSync(p, Buffer.from(shot.result.data, 'base64'));
  console.log('screenshot: ' + p);
}

if (errors.length) { console.log(`\n${errors.length} errori console:`); errors.slice(0, 5).forEach((e) => console.log('  ' + e)); }

console.log(fail === 0 ? '\nAUDIT TRADUZIONE: tutto verde' : `\nAUDIT TRADUZIONE: ${fail} problemi`);
ws.close();
proc.kill('SIGTERM');
setTimeout(() => process.exit(fail === 0 ? 0 : 1), 800);
