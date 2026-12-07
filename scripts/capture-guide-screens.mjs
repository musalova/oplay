// Cattura gli screenshot REALI della web app di produzione per la guida
// illustrata (/guida). Usa Chrome headless via CDP sulla URL pubblica del
// relay: le immagini sono esattamente ciò che un utente vede, niente mock.
// Uso: node scripts/capture-guide-screens.mjs [baseUrl]
import { spawn } from 'child_process';
import { mkdirSync, writeFileSync } from 'fs';
import { mkdtempSync } from 'fs';
import { join } from 'path';

const BASE = (process.argv[2] || 'https://oplay-relay.oplay-music.workers.dev').replace(/\/+$/, '');
const OUT = join(process.cwd(), 'cloud', 'relay', 'pages', 'guida', 'img');
mkdirSync(OUT, { recursive: true });
const PORT = 9310 + Math.floor(Math.random() * 40);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch(width, height, mobile) {
  const prof = mkdtempSync(join(process.env.TEMP, 'mh-shots-'));
  const args = [
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`, '--no-first-run',
    '--headless=new', '--disable-features=Translate', '--mute-audio',
    '--autoplay-policy=no-user-gesture-required', `--window-size=${width},${height}`,
  ];
  if (mobile) args.push('--user-agent=Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1');
  const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', [...args, BASE], { stdio: 'ignore' });
  let pages;
  for (let i = 0; i < 30 && !pages; i++) {
    await sleep(500);
    try { pages = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); } catch { /* avvio */ }
  }
  const page = pages?.find((p) => p.type === 'page');
  if (!page) throw new Error('pagina non trovata');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let id = 0;
  const pend = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); }
  };
  const send = (method, params) => new Promise((res) => {
    const i = ++id;
    pend.set(i, res);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    return r.result?.result?.value;
  };
  const nav = async (url) => { await send('Page.navigate', { url }); };
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(OUT, name), Buffer.from(r.result.data, 'base64'));
    console.log('  catturato', name);
  };
  await send('Runtime.enable', {});
  await send('Page.enable', {});
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile });
  return { chrome, ws, ev, nav, shot };
}

console.log('screenshot da', BASE, '→', OUT);

// ---- Mobile: il percorso iPhone/browser ----
{
  const { chrome, ws, ev, nav, shot } = await launch(390, 844, true);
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
    ws.close();
    chrome.kill();
  }
}

// ---- Desktop: come appare l'app installata su PC ----
{
  const { chrome, ws, ev, shot } = await launch(1280, 800, false);
  try {
    await sleep(4000);
    await ev(`(() => { const b=[...document.querySelectorAll('button')].find(x=>x.innerText.includes('Continua senza PC')); if(b) b.click(); return true; })()`);
    await sleep(6000);
    await shot('d-home.png');
  } finally {
    ws.close();
    chrome.kill();
  }
}
console.log('fine — immagini in', OUT);
