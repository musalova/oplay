// Audit LIVE browser del relay cloud — NON gira in CI. Apre la PWA servita
// dalla Worker in Chrome reale (senza disattivare CORS), entra in modalità
// "senza PC", cerca un brano, lo suona e prova il seek/range oltre il primo MB.
// Uso: node scripts/audit-cloud-relay-browser.mjs https://oplay-relay.<sub>.workers.dev
import { spawn } from 'child_process';
import { mkdtempSync } from 'fs';
import { join } from 'path';

const BASE = (process.argv[2] || process.env.MH_CLOUD_RELAY || '').replace(/\/+$/, '');
// Debug globals (__poDbg/__ytDbg) solo col flag esplicito (Fase 2.2)
const AUDIT_URL = BASE + (BASE.includes('?') ? '&' : '?') + 'mh-debug=1';
if (!/^https:\/\//.test(BASE) && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(BASE)) {
  console.error('Uso: node scripts/audit-cloud-relay-browser.mjs https://oplay-relay.<sub>.workers.dev');
  process.exit(2);
}
const PORT = 9246 + Math.floor(Math.random() * 40);
const prof = mkdtempSync(join(process.env.TEMP, 'mh-cloud-relay-audit-'));
const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', [
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`, '--no-first-run',
  '--headless=new', '--disable-features=Translate', '--mute-audio',
  '--autoplay-policy=no-user-gesture-required', '--window-size=390,844', AUDIT_URL,
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
  if (!ok) fail++;
};

try {
  let pages;
  for (let i = 0; i < 30 && !pages; i++) {
    await sleep(500);
    try { pages = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); } catch { /* Chrome in avvio */ }
  }
  const page = pages?.find((p) => p.type === 'page' && p.url.startsWith(BASE));
  if (!page) throw new Error('pagina Chrome non trovata');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let id = 0;
  const pend = new Map();
  const errors = [];
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); }
    if (d.method === 'Runtime.exceptionThrown') errors.push(String(d.params?.exceptionDetails?.exception?.description || d.params?.exceptionDetails?.text).slice(0, 220));
  };
  const send = (method, params) => new Promise((res) => {
    const i = ++id;
    pend.set(i, res);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    const v = r.result?.result;
    if (v && v.value !== undefined) return v.value;
    if (r.result?.exceptionDetails) return 'ERR: ' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
    return JSON.stringify(r.result).slice(0, 500);
  };
  const waitFor = async (expr, ms = 20000) => {
    for (let t = 0; t < ms; t += 250) {
      if (await ev(expr).catch(() => false)) return true;
      await sleep(250);
    }
    return false;
  };
  await send('Runtime.enable', {});
  await send('Page.enable', {});

  check('gate pubblico raggiungibile', await waitFor(`document.body.innerText.includes('Continua senza PC')`, 20000));
  const clicked = await ev(`(() => { const b=[...document.querySelectorAll('button')].find(x=>x.innerText.includes('Continua senza PC')); if(!b) return false; b.click(); return true; })()`);
  check('click "Continua senza PC"', clicked === true);
  check('boot standalone dopo reload', await waitFor(`!!window.__app && window.__mhRemote && __mhRemote.isStandalone()`, 20000));
  await sleep(2500);
  const boot = await ev(`JSON.stringify({
    standalone: __mhRemote.isStandalone(), conf: __mhRemote.hasRemoteConf(), online: __mhRemote.isOnline(),
    gate: document.body.innerText.includes('Codice di pairing'), href: location.href,
  })`);
  const bj = JSON.parse(boot);
  check('standalone attivo e niente pairing/gate', bj.standalone === true && bj.conf === false && bj.gate === false, boot);
  const swReady = await ev(`navigator.serviceWorker ? navigator.serviceWorker.ready.then((r) => !!r.active).catch(() => false) : false`);
  check('service worker attivo sulla PWA HTTPS', swReady === true);

  await ev(`__app.getState().seedSearch('rick astley never gonna give you up'); 'seeded'`);
  const rowSel = '.track-row button[aria-label^="Riproduci "]';
  check('ricerca YouTube via relay produce risultati', await waitFor(`!!document.querySelector('${rowSel}')`, 45000));
  const first = await ev(`(() => { const b=document.querySelector('${rowSel}'); if(!b) return null; const row=b.closest('.track-row'); return { label:b.getAttribute('aria-label'), text:row?.innerText?.slice(0,160) }; })()`);
  console.log('  primo risultato:', JSON.stringify(first));
  await ev(`document.querySelector('${rowSel}')?.click(); 'clicked'`);

  let playback = null;
  for (let i = 0; i < 75; i++) {
    await sleep(1000);
    const raw = await ev(`JSON.stringify((() => {
      const a=[...document.querySelectorAll('audio')].find((x)=>x.src) || document.querySelector('audio');
      return {
        cur: __app.getState().player.current?.title || null,
        playing: __app.getState().player.playing,
        src: a?.src?.slice(0,180) || '', time: a?.currentTime || 0, dur: a?.duration || 0,
        ready: a?.readyState || 0, err: a?.error?.code || 0,
        po: window.__poDbg || null,
        yt: { picked: window.__ytDbg?.picked, minter: window.__ytDbg?.minter, gTok: window.__ytDbg?.gTok, vTok: window.__ytDbg?.vTok },
      };
    })())`);
    playback = JSON.parse(raw);
    if (playback.time > 2 && !playback.err) break;
  }
  console.log('  playback state:', JSON.stringify(playback));
  const origin = new URL(BASE).origin;
  check('player risolve un brano', !!playback?.cur, playback?.cur || 'nessun current');
  check('src media passa dal relay same-origin /media', (playback?.src || '').includes(`${origin}/media?url=`), playback?.src || 'src vuoto');
  check('PoToken/BotGuard arriva pronto nel browser', playback?.po?.stage === 'ready', JSON.stringify(playback?.po));
  check('riproduzione oltre 2 secondi senza errore media', playback?.time > 2 && !playback?.err, `time=${playback?.time} err=${playback?.err} ready=${playback?.ready}`);

  if (playback?.time > 2 && !playback?.err) {
    await ev(`(() => { const a=[...document.querySelectorAll('audio')].find((x)=>x.src); if (a && isFinite(a.duration) && a.duration > 90) a.currentTime = Math.min(75, a.duration/2); return true; })()`);
    await sleep(3500);
    const seek = await ev(`JSON.stringify((() => { const a=[...document.querySelectorAll('audio')].find((x)=>x.src); return { time:a?.currentTime||0, err:a?.error?.code||0, ready:a?.readyState||0, dur:a?.duration||0 }; })())`);
    const sj = JSON.parse(seek);
    check('seek/range oltre il primo MB continua', sj.time > 20 && !sj.err, seek);
  }
  const resources = await ev(`JSON.stringify({ proxy: performance.getEntriesByType('resource').filter((e)=>e.name.includes('/proxy?')).length, media: performance.getEntriesByType('resource').filter((e)=>e.name.includes('/media?')).length })`);
  const rj = JSON.parse(resources);
  check('resource timing conferma chiamate /proxy e /media', rj.proxy > 0 && rj.media > 0, resources);
  check('nessuna eccezione pagina', errors.length === 0, errors.slice(0, 2).join(' | '));
  ws.close();
} finally {
  chrome.kill();
}
process.exit(fail ? 1 : 0);
