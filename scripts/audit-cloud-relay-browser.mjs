// Audit LIVE browser del relay cloud — NON gira in CI. Apre la PWA servita
// dalla Worker in Chrome reale (senza disattivare CORS), entra in modalità
// "senza PC", cerca un brano, lo suona e prova il seek/range oltre il primo MB.
// Uso: node scripts/audit-cloud-relay-browser.mjs https://oplay-relay.<sub>.workers.dev
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { createChecker, launchChrome, sleep } from './cdp.mjs';

const BASE = (process.argv[2] || process.env.MH_CLOUD_RELAY || '').replace(/\/+$/, '');
// Debug globals (__poDbg/__ytDbg) solo col flag esplicito (Fase 2.2)
const AUDIT_URL = BASE + (BASE.includes('?') ? '&' : '?') + 'mh-debug=1';
if (!/^https:\/\//.test(BASE) && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(BASE)) {
  console.error('Uso: node scripts/audit-cloud-relay-browser.mjs https://oplay-relay.<sub>.workers.dev');
  process.exit(2);
}
const prof = mkdtempSync(join(process.env.TEMP, 'mh-cloud-relay-audit-'));
const { proc: chrome, cdp } = await launchChrome({
  userDataDir: prof,
  url: AUDIT_URL,
  extraArgs: ['--no-first-run', '--headless=new', '--disable-features=Translate', '--mute-audio',
    '--autoplay-policy=no-user-gesture-required', '--window-size=390,844'],
  pageMatch: (p) => p.type === 'page' && p.url.startsWith(BASE),
});
const checker = createChecker();
const check = checker.check;

try {
  const errors = cdp.exceptions;
  const ev = (e) => cdp.evSoft(e, { slice: 500 });
  const waitFor = (expr, ms = 20000) => cdp.waitFor(expr, { timeoutMs: ms, intervalMs: 250 });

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
  cdp.close();
} finally {
  chrome.kill();
}
process.exit(checker.failed ? 1 : 0);
