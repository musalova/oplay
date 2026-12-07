// Audit GRAFICO della vista Statistiche (StatsView) a viewport telefono,
// col telefono ONLINE verso un PC finto implementato in-processo:
// risponde a /api/info, /api/call (shape minime ma coerenti) e /api/events.
// Le statistiche portano valori GRANDI e prev* (badge ±%): il caso peggiore
// realistico per il layout. Misura overflow orizzontale + screenshot.
// Output PNG in %TEMP%\mh-stats-shots.
import { createServer } from 'http';
import { readFile, mkdir, writeFile } from 'fs/promises';
import { join, extname } from 'path';
import { spawn } from 'child_process';

const ROOT = 'out/renderer';
const SHOTS = `${process.env.TEMP}\\mh-stats-shots`;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };

const vid = {
  rick: 'dQw4w9WgXcQ', gangnam: '9bZkp7q19f0', despacito: 'kJQP7kiw5Fk', shape: 'JGwWNGJdvx8',
  bohem: 'fJ9rUzIMcZQ', spirit: 'hTWKbfoikeg',
};
const tr = (id, v, title, artist, over = {}) => ({
  id, videoId: v, title, artist, filePath: `/lib/${id}.mp3`, addedAt: 0,
  playCount: 0, liked: false, durationS: 195 + (id * 17) % 140, genre: 'pop',
  thumbnail: `https://i.ytimg.com/vi/${v}/mqdefault.jpg`, ...over,
});
const lib = [
  tr(1, vid.rick, 'Never Gonna Give You Up', 'Rick Astley', { liked: true, playCount: 34 }),
  tr(2, vid.gangnam, 'Gangnam Style', 'PSY', { playCount: 12 }),
  tr(3, vid.despacito, 'Despacito', 'Luis Fonsi', { liked: true, playCount: 51, genre: 'latin' }),
  tr(7, vid.bohem, 'Bohemian Rhapsody', 'Queen', { liked: true, playCount: 61, genre: 'rock' }),
];
const now = Date.now();

const bigStats = {
  days: 30,
  minutes: 2617, plays: 843, completes: 800, skips: 121, likes: 37,
  topTracks: [
    { title: 'Bohemian Rhapsody (Remastered 2011)', artist: 'Queen', videoId: vid.bohem, thumbnail: `https://i.ytimg.com/vi/${vid.bohem}/mqdefault.jpg`, count: 48, minutes: 283 },
    { title: 'Never Gonna Give You Up', artist: 'Rick Astley', videoId: vid.rick, thumbnail: `https://i.ytimg.com/vi/${vid.rick}/mqdefault.jpg`, count: 41, minutes: 144 },
    { title: 'Despacito (feat. Daddy Yankee)', artist: 'Luis Fonsi', videoId: vid.despacito, thumbnail: `https://i.ytimg.com/vi/${vid.despacito}/mqdefault.jpg`, count: 35, minutes: 122 },
    { title: 'Smells Like Teen Spirit', artist: 'Nirvana', videoId: vid.spirit, thumbnail: `https://i.ytimg.com/vi/${vid.spirit}/mqdefault.jpg`, count: 29, minutes: 136 },
  ],
  topArtists: [
    { artist: 'Queen', count: 96, minutes: 512 },
    { artist: 'Rick Astley', count: 71, minutes: 240 },
    { artist: 'Luis Fonsi', count: 58, minutes: 203 },
    { artist: 'Nirvana', count: 44, minutes: 198 },
    { artist: 'Artista Dal Nome Lunghissimo Featuring Qualcuno', count: 31, minutes: 121 },
  ],
  topGenres: [
    { genre: 'pop', count: 132 }, { genre: 'rock', count: 96 }, { genre: 'latin', count: 58 },
    { genre: 'electronic dance music', count: 31 }, { genre: 'hip hop italiano', count: 22 },
  ],
  hourHist: [12, 4, 1, 0, 0, 2, 8, 22, 35, 41, 38, 30, 44, 52, 48, 39, 33, 28, 41, 55, 63, 48, 31, 19],
  sinceTs: now - 86400000 * 320,
  prevMinutes: 1240, prevPlays: 402,
};
const ref = (t) => ({ videoId: t.videoId, title: t.title, artist: t.artist, durationS: t.durationS, thumbnail: t.thumbnail, source: 'ytmusic' });
const playlists = [
  { id: 5, name: 'Estate', kind: 'lista', createdAt: now - 86400000 * 40, tracks: [lib[0], lib[2]] },
];

// ---- PC finto: shape minime coerenti per i canali usati da boot/Home/StatsView.
// I canali non mappati rispondono null e vengono LOGGATI per iterare.
const seenChannels = new Map();
const answers = {
  'lib:list': lib,
  'lib:stats': { trackCount: 4, totalMinutes: 2617, playlistCount: 1, burnedCount: 1, topArtists: [{ artist: 'Queen', weight: 9 }], topGenres: [{ genre: 'pop', weight: 12 }] },
  'lib:listen-stats': bigStats,
  'lib:recent': lib.map(ref),
  'lib:remoteLikes': [],
  'lib:negative': [],
  'lib:taste': [],
  'pl:list': playlists,
  'dl:list': [],
  'burn:list': [],
  'settings:get': {},
  'users:list': [{ id: 1, name: 'Casa', avatar: null, color: null }],
  'users:current': 1,
  'device:whoami': { admin: false, user: 1 },
  'rec:suggest': [],
  'yt:charts': [],
  'app:updStatus': { state: 'idle' },
  'backup:list': [],
  'cd:list': [],
};

const srv = createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/api/info') {
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
    res.end(JSON.stringify({ name: 'OPLAY', version: '9.9.9-test', host: 'pc', caps: ['phoneCopyUpload'] }));
    return;
  }
  if (u.pathname === '/api/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'access-control-allow-origin': '*' });
    res.write(': ok\n\n');
    const iv = setInterval(() => { try { res.write(': ping\n\n'); } catch { clearInterval(iv); } }, 15000);
    req.on('close', () => clearInterval(iv));
    return;
  }
  if (u.pathname === '/api/call' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      let c = null;
      try { c = JSON.parse(body).c; } catch { /* */ }
      seenChannels.set(c, (seenChannels.get(c) ?? 0) + 1);
      const r = Object.prototype.hasOwnProperty.call(answers, c) ? answers[c] : null;
      res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
      res.end(JSON.stringify({ r }));
    });
    return;
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' });
    res.end();
    return;
  }
  // statici del renderer
  try {
    const p = join(ROOT, decodeURIComponent(u.pathname) === '/' ? 'index.html' : decodeURIComponent(u.pathname));
    const b = await readFile(p);
    res.writeHead(200, { 'content-type': MIME[extname(p)] ?? 'application/octet-stream', 'access-control-allow-origin': '*' });
    res.end(b);
  } catch {
    const b = await readFile(join(ROOT, 'index.html'));
    res.writeHead(200, { 'content-type': 'text/html' }); res.end(b);
  }
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const PORT = srv.address().port;
await mkdir(SHOTS, { recursive: true });
console.log(`server finto su :${PORT}`);

const prof = `${process.env.TEMP}\\mh-statsvis-${Date.now()}`;
const chrome = spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', [
  `--remote-debugging-port=9235`, `--user-data-dir=${prof}`, '--no-first-run',
  '--headless=new', '--disable-web-security', '--disable-features=Translate',
  '--mute-audio', '--autoplay-policy=no-user-gesture-required', `http://127.0.0.1:${PORT}/`,
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SEED = `
localStorage.clear();
localStorage.setItem('mh-remote-conf', JSON.stringify({base:'http://127.0.0.1:${PORT}', token:'test', user:1}));
localStorage.setItem('mh-was-online','1');
localStorage.setItem('mh-user','1');
localStorage.setItem('mh-pref-onboarded','true');
localStorage.setItem('mh-device-volume','0.6');
'seeded'`;

try {
  let pages;
  for (let i = 0; i < 20 && !pages; i++) {
    await sleep(500);
    try { pages = await (await fetch('http://127.0.0.1:9235/json')).json(); } catch {}
  }
  const page = pages?.find((p) => p.type === 'page' && p.url.includes(String(PORT)));
  if (!page) { console.log('FAIL: chrome page'); process.exit(1); }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0; const pend = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
  const send = (mth, p) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method: mth, params: p })); });
  const ev = async (e) => {
    const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true });
    const v = r.result?.result;
    if (v && v.value !== undefined) return v.value;
    if (r.result?.exceptionDetails) return 'ERR: ' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
    return JSON.stringify(r.result).slice(0, 400);
  };
  const errors = [];
  ws.addEventListener('message', (m) => {
    const d = JSON.parse(m.data);
    if (d.method === 'Runtime.exceptionThrown') errors.push('exc: ' + String(d.params?.exceptionDetails?.exception?.description || d.params?.exceptionDetails?.text).slice(0, 200));
  });
  await send('Runtime.enable', {}); await send('Page.enable', {}); await send('Log.enable', {});

  await ev(SEED);
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });
  for (let i = 0; i < 60; i++) { if (await ev('!!window.__app').catch(() => false)) break; await sleep(300); }
  await sleep(3000);

  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    const file = join(SHOTS, `${name}.png`);
    await writeFile(file, Buffer.from(r.result.data, 'base64'));
    return file;
  };

  // Overflow orizzontale SOLO dentro l'overlay StatsView: per ogni elemento
  // della vista, esce dal viewport o dal suo contenitore card/pannello?
  const probeStats = async (name) => {
    const m = await ev(`JSON.stringify((() => {
      const vw = innerWidth;
      const root = document.querySelector('.fixed.inset-x-0.z-50');
      if (!root) return { err: 'statsview non in DOM' };
      const out = { vw, scrollX: document.documentElement.scrollWidth, cards: [], rows: [], vp: [] };
      // 1. elementi che superano il viewport (solo dentro la vista)
      for (const e of root.querySelectorAll('*')) {
        const r = e.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        if (r.right > vw + 2) {
          out.vp.push({ cls: String(e.className?.baseVal ?? e.className).slice(0, 60), over: Math.round(r.right - vw), txt: (e.childNodes.length <= 2 ? e.textContent : '').trim().slice(0, 30) });
        }
      }
      // 2. elementi che sbordano dalla CARD che li contiene (il bordo visivo)
      for (const card of root.querySelectorAll('.rounded-2xl')) {
        const cr = card.getBoundingClientRect();
        for (const e of card.querySelectorAll('*')) {
          if (e.children.length > 3) continue;
          const r = e.getBoundingClientRect();
          if (!r.width || !r.height) continue;
          if (r.right > cr.right + 1 || r.left < cr.left - 1) {
            out.cards.push({ cls: String(e.className?.baseVal ?? e.className).slice(0, 60), overCard: Math.round(r.right - cr.right), txt: e.textContent.trim().slice(0, 40) });
          }
        }
      }
      // 3. dimensioni reali delle card totali per analisi
      const grid = root.querySelector('.grid.grid-cols-2, .grid.md\\\\:grid-cols-4');
      if (grid) {
        const card = grid.children[0];
        if (card) {
          const val = card.querySelector('.text-xl, .font-black');
          const inner = card.getBoundingClientRect().width - 32;
          out.gridCard = { cardW: Math.round(card.getBoundingClientRect().width), innerW: Math.round(inner), valW: val ? Math.round(val.getBoundingClientRect().width) : 0, valTxt: val?.textContent?.slice(0, 30) };
        }
      }
      out.vp = out.vp.slice(0, 8); out.cards = out.cards.slice(0, 8);
      return out;
    })())`);
    console.log(`\n--- ${name} ---\n${m}`);
    return shot(name);
  };

  const run = async (label, w, h) => {
    console.log(`\n===== ${label} ${w}x${h} =====`);
    await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });
    for (let i = 0; i < 40; i++) { if (await ev('!!window.__app').catch(() => false)) break; await sleep(300); }
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 3, mobile: true });
    await send('Emulation.setTouchEmulationEnabled', { enabled: true });
    await sleep(2500);
    const online = await ev(`document.body.textContent.includes('PC non raggiungibile') ? 'OFFLINE-banner' : 'online-ish'`);
    console.log('stato connessione:', online);
    await ev(`[...document.querySelectorAll('button')].find(b => (b.title||'').includes('statistiche di ascolto'))?.click(); 'ok'`);
    await sleep(1800);
    console.log('statsview aperta:', await ev(`!!document.querySelector('.fixed.inset-x-0.z-50')`));
    await probeStats(`${label}-stats-top`);
    await ev(`document.querySelector('.fixed.inset-x-0.z-50')?.scrollTo(0, 500); 'ok'`);
    await sleep(600);
    await probeStats(`${label}-stats-mid`);
    await ev(`document.querySelector('.fixed.inset-x-0.z-50')?.scrollTo(0, 99999); 'ok'`);
    await sleep(700);
    await probeStats(`${label}-stats-bottom`);
    await ev(`document.querySelector('.fixed.inset-x-0.z-50')?.scrollTo(0, 0); 'ok'`);
    await sleep(400);
    await ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Da sempre')?.click(); 'ok'`);
    await sleep(1000);
    await probeStats(`${label}-stats-sempre`);
  };

  await run('phone390', 390, 844);
  await run('phone360', 360, 740);

  console.log('\n===== canali chiamati dal renderer =====');
  console.log([...seenChannels.entries()].map(([c, n]) => `${c}×${n}`).join(' '));
  console.log('\n===== eccezioni =====');
  console.log(errors.length ? [...new Set(errors)].slice(0, 10).join('\n') : '(pulito)');
  console.log(`\nScreenshot in ${SHOTS}`);
} finally {
  chrome.kill();
  srv.close();
}
