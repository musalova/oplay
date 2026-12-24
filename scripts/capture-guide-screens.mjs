// Cattura gli screenshot REALI della web app di produzione per la guida
// illustrata (/guida). Usa Chrome headless via CDP sulla URL pubblica del
// relay: le immagini sono esattamente ciò che un utente vede, niente mock.
// Uso: node scripts/capture-guide-screens.mjs [baseUrl]
import { mkdirSync } from 'fs';
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { launchChrome, sleep } from './cdp.mjs';

const BASE = (process.argv[2] || 'https://oplay-relay.oplay-music.workers.dev').replace(/\/+$/, '');
const OUT = join(process.cwd(), 'cloud', 'relay', 'pages', 'guida', 'img');
mkdirSync(OUT, { recursive: true });

async function launch(width, height, mobile) {
  const prof = mkdtempSync(join(process.env.TEMP, 'mh-shots-'));
  const extraArgs = [
    '--no-first-run', '--headless=new', '--disable-features=Translate', '--mute-audio',
    '--autoplay-policy=no-user-gesture-required', `--window-size=${width},${height}`,
  ];
  if (mobile) extraArgs.push('--user-agent=Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17_4 Mobile/15E148 Safari/604.1');
  const { proc: chrome, cdp } = await launchChrome({ userDataDir: prof, url: BASE, extraArgs });
  const { send } = cdp;
  const ev = cdp.evOrUndefined;
  const nav = async (url) => { await send('Page.navigate', { url }); };
  const shot = async (name) => {
    await cdp.screenshot(join(OUT, name));
    console.log('  catturato', name);
  };
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile });
  return { chrome, cdp, ev, nav, shot };
}

console.log('screenshot da', BASE, '→', OUT);

// ---- Mobile: il percorso iPhone/browser ----
{
  const { chrome, cdp, ev, nav, shot } = await launch(390, 844, true);
  try {
    // 1. la pagina download (prima cosa che l'utente vede dal link condiviso)
    await nav(`${BASE}/download/`);
    await sleep(2500);
    await shot('hub-mobile.png');

    // 2. gate della web app col bottone senza PC
    await nav(`${BASE}/`);
    await sleep(4000);
    await shot('m-gate.png');

    // 3. entra in standalone e mostra la home
    await ev(`(() => { const b=[...document.querySelectorAll('button')].find(x=>x.innerText.includes('Continua senza PC')); if(b) b.click(); return true; })()`);
    await sleep(6000);
    await shot('m-home.png');

    // Il suggerimento "Aggiungi a schermata Home" è protagonista della home al
    // primo avvio (ed è giusto che nella guida si veda) — ma copre ricerca e
    // player: va chiuso per gli shot successivi.
    await ev(`(() => { const b=[...document.querySelectorAll('button')].find(x=>x.innerText.trim()==='Ho capito'); if(b) b.click(); return true; })()`);
    await sleep(800);

    // 4. ricerca reale con risultati
    await ev(`__app.getState().seedSearch('rick astley never gonna give you up'); 'ok'`);
    for (let i = 0; i < 40; i++) {
      await sleep(500);
      if (await ev(`!!document.querySelector('.track-row button[aria-label^="Riproduci "]')`)) break;
    }
    await sleep(1200);
    await shot('m-search.png');

    // 5. riproduzione vera: click sul primo risultato, attesa avvio, shot
    await ev(`document.querySelector('.track-row button[aria-label^="Riproduci "]')?.click(); 'ok'`);
    for (let i = 0; i < 40; i++) {
      await sleep(1000);
      const t = await ev(`(() => { const a=document.querySelector('audio'); return a ? a.currentTime : 0; })()`);
      if (t > 1.5) break;
    }
    await sleep(600);
    // apri il player a tutto schermo se c'è il modo, altrimenti la barra basta
    await ev(`(() => { const pb=document.querySelector('[class*=cursor-pointer]'); return !!pb; })()`);
    await shot('m-player.png');
    console.log('  player time:', await ev(`document.querySelector('audio')?.currentTime || 0`));
  } finally {
    cdp.close();
    chrome.kill();
  }
}

// ---- Desktop: come appare l'app installata su PC ----
{
  const { chrome, cdp, ev, shot } = await launch(1280, 800, false);
  try {
    await sleep(4000);
    await ev(`(() => { const b=[...document.querySelectorAll('button')].find(x=>x.innerText.includes('Continua senza PC')); if(b) b.click(); return true; })()`);
    await sleep(6000);
    await shot('d-home.png');
  } finally {
    cdp.close();
    chrome.kill();
  }
}
console.log('fine — immagini in', OUT);
