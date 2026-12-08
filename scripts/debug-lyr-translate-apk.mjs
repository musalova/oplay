// Regressione traduzione testi su APK reale (bug 0.6.8: mhFetch/CapacitorHttp
// riceveva 429 da Google per fingerprinting TLS — la fetch della WebView passa).
// Richiede: emulatore/device adb con APK installato. Uso: node scripts/debug-lyr-translate-apk.mjs
import { execFileSync } from 'child_process';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ADB = process.env.LOCALAPPDATA + '/Android/Sdk/platform-tools/adb.exe';
const adb = (args) => { try { return execFileSync(ADB, args, { encoding: 'utf8', stdio: ['pipe','pipe','pipe'] }).trim(); } catch { return ''; } };
const DEV = adb(['devices']).split(/\r?\n/)[1]?.split(/\s/)[0];

adb(['-s', DEV, 'shell', 'am', 'force-stop', 'com.masterhype.app']);
await sleep(1500);
// azzera pref lingua per simulare utente che non ha mai scelto — ma conserva il resto
adb(['-s', DEV, 'shell', 'am', 'start', '-n', 'com.masterhype.app/.MainActivity']);
await sleep(6000);
let pid = '';
for (let i = 0; i < 20 && !pid; i++) { pid = adb(['-s', DEV, 'shell', 'pidof', 'com.masterhype.app']).split(/\s/)[0]; if (!pid) await sleep(1000); }
if (!pid) { console.log('FATAL: app non avviata'); process.exit(1); }
console.log('app avviata, pid:', pid);
adb(['-s', DEV, 'forward', 'tcp:9229', `localabstract:webview_devtools_remote_${pid}`]);

let page = null;
for (let i = 0; i < 15; i++) {
  try {
    const pages = await (await fetch('http://127.0.0.1:9229/json')).json();
    page = pages.find((p) => p.type === 'page' && (p.url.includes('localhost') || p.url.includes('capacitor')));
    if (page) break;
  } catch { /* retry */ }
  await sleep(1000);
}
if (!page) { console.log('FATAL: webview non trovata'); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const send = (mth, p) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method: mth, params: p })); });
const ev = async (e, timeout = 30_000) => {
  const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true, timeout });
  return r.result?.result?.value ?? 'ERR: ' + (r.result?.exceptionDetails?.exception?.description ?? '').slice(0, 250);
};
for (let i = 0; i < 25; i++) {
  if (await ev(`typeof window.__app?.getState === 'function'`) === true) break;
  await sleep(1000);
}
await sleep(2000);
// stato pulito: utente al primo uso della feature
await ev(`localStorage.setItem('mh-pref-lyr-lang', JSON.stringify('orig')); 'ok'`);

let fail = 0;
const check = (ok, label, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ' — ' + extra : ''}`); if (!ok) fail++; };

await ev(`window.__app.getState().play({ videoId: 'fJ9rUzIMcZQ', title: 'Bohemian Rhapsody', artist: 'Queen', thumbnail: '', durationS: 354 })`);
await sleep(1500);
await ev(`[...document.querySelectorAll('.player-bar [role="button"]')].at(-1)?.click()`);
await sleep(2500);

// 1. testo originale in inglese DEVE apparire (pref = orig)
let lyrOk = false;
for (let i = 0; i < 20; i++) {
  const t = await ev(`document.body.innerText`);
  if (typeof t === 'string' && /real life|fantasy/i.test(t)) { lyrOk = true; break; }
  await sleep(1000);
}
check(lyrOk, 'testo originale in inglese visibile (pref=orig)');

// 2. click su Italiano
await ev(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Italiano')?.click()`);
let trOk = false;
for (let i = 0; i < 25; i++) {
  const t = await ev(`document.body.innerText`);
  if (typeof t === 'string' && /vita reale|fantasia|realtà/i.test(t)) { trOk = true; break; }
  if (typeof t === 'string' && /Traduzione non disponibile/i.test(t)) break;
  await sleep(1000);
}
check(trOk, 'testo tradotto in italiano dopo il click');

// 3. cache v2 scritta al cold-start
const v2 = await ev(`Object.keys(JSON.parse(localStorage.getItem('mh-lyrtrans-cache-v2') ?? '{}')).length`);
check(Number(v2) >= 1, 'cache v2 persistita', `chiavi=${v2}`);

// 4. ritorno su Originale: testo inglese di nuovo
await ev(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Originale')?.click()`);
await sleep(1500);
const backOk = /real life|fantasy/i.test(String(await ev(`document.body.innerText`)));
check(backOk, 'ritorno a Originale ripristina il testo inglese');

// 5. la scelta persiste: rientro in italiano = istantaneo da cache, nessuna rete
await ev(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Italiano')?.click()`);
await sleep(2000);
const fastOk = /vita reale|fantasia|realtà/i.test(String(await ev(`document.body.innerText`)));
check(fastOk, 'seconda attivazione italiano istantanea (cache)');

const shot = await send('Page.captureScreenshot', { format: 'png' }).catch(() => null);
if (shot?.result?.data) {
  const { writeFileSync } = await import('fs');
  writeFileSync(process.env.TEMP + '/mh-apk-cold.png', Buffer.from(shot.result.data, 'base64'));
}
ws.close();
console.log(fail === 0 ? 'COLD-START: TUTTO VERDE' : 'COLD-START: problemi');
process.exit(fail === 0 ? 0 : 1);
