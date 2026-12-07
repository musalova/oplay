// Audit RESPONSIVE completo: tutte le schermate a viewport telefono piccolo
// (360×740) e medio (390×844), col telefono ONLINE verso un PC finto.
// Per ogni schermata: overflow orizzontale (elementi visibili oltre il
// viewport, esclusi i container scrollabili intenzionali: shelf/hscroll),
// immagini rotte, errori console. Screenshot in %TEMP%\mh-resp-shots.
import { createServer } from 'http';
import { readFile, mkdir, writeFile } from 'fs/promises';
import { join, extname } from 'path';
import { spawn } from 'child_process';

const ROOT = 'out/renderer';
const SHOTS = `${process.env.TEMP}\\mh-resp-shots`;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };

const vid = {
  rick: 'dQw4w9WgXcQ', gangnam: '9bZkp7q19f0', despacito: 'kJQP7kiw5Fk', shape: 'JGwWNGJdvx8',
  bohem: 'fJ9rUzIMcZQ', spirit: 'hTWKbfoikeg', faded: '60ItHLz5WEA', imagine: 'YkgkThdzX-8',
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
  tr(4, vid.shape, 'Shape of You', 'Ed Sheeran', { playCount: 22 }),
  tr(7, vid.bohem, 'Bohemian Rhapsody (Remastered 2011) — versione lunga', 'Queen', { liked: true, playCount: 61, genre: 'rock' }),
  tr(8, vid.spirit, 'Smells Like Teen Spirit', 'Nirvana', { playCount: 15, genre: 'rock' }),
  tr(9, vid.faded, 'Faded', 'Alan Walker', { playCount: 7, genre: 'electronic' }),
  tr(10, vid.imagine, 'Imagine', 'John Lennon', { liked: true, playCount: 27, genre: 'rock' }),
];
const now = Date.now();
const ref = (t) => ({ videoId: t.videoId, title: t.title, artist: t.artist, durationS: t.durationS, thumbnail: t.thumbnail, source: 'ytmusic' });

const bigStats = {
  days: 30, minutes: 2617, plays: 843, completes: 800, skips: 121, likes: 37,
  topTracks: lib.slice(0, 4).map((t, i) => ({ title: t.title, artist: t.artist, videoId: t.videoId, thumbnail: t.thumbnail, count: 48 - i * 7, minutes: 283 - i * 40 })),
  topArtists: [
    { artist: 'Queen', count: 96, minutes: 512 }, { artist: 'Rick Astley', count: 71, minutes: 240 },
    { artist: 'Luis Fonsi', count: 58, minutes: 203 }, { artist: 'Nirvana', count: 44, minutes: 198 },
  ],
  topGenres: [{ genre: 'pop', count: 132 }, { genre: 'rock', count: 96 }, { genre: 'latin', count: 58 }, { genre: 'electronic dance music', count: 31 }],
  hourHist: [12, 4, 1, 0, 0, 2, 8, 22, 35, 41, 38, 30, 44, 52, 48, 39, 33, 28, 41, 55, 63, 48, 31, 19],
  sinceTs: now - 86400000 * 320,
  prevMinutes: 1240, prevPlays: 402,
};
const playlists = [
  { id: 5, name: 'Estate 2026 — i brani della spiaggia', kind: 'lista', createdAt: now - 86400000 * 40, tracks: [lib[0], lib[2], lib[4]] },
  { id: 6, name: 'Rock forever', kind: 'lista', createdAt: now - 86400000 * 90, tracks: [lib[4], lib[5], lib[7]] },
];

const seenChannels = new Map();
const sug = lib.slice(0, 5).map((t) => ({ ...ref(t), score: 1, reason: 'perché ascolti Rick Astley', sources: ['taste'] }));
const answers = {
  'lib:list': lib,
  'lib:stats': { trackCount: 8, totalMinutes: 2617, playlistCount: 2, burnedCount: 1, topArtists: [{ artist: 'Queen', weight: 9 }, { artist: 'Rick Astley', weight: 8 }], topGenres: [{ genre: 'pop', weight: 12 }, { genre: 'rock', weight: 7 }] },
  'lib:listen-stats': bigStats,
  'lib:recent': lib.map(ref),
  'lib:remoteLikes': [],
  'lib:negative': [],
  'lib:taste': [{ kind: 'artist', value: 'queen', weight: 9 }, { kind: 'genre', value: 'pop', weight: 12 }],
  'lib:affinity': [],
  'lib:cooc': [],
  'lib:ctxgrid': [],
  'pl:list': playlists,
  'dl:list': [
    { id: 'j1', track: ref(lib[4]), status: 'done', percent: 100 },
    { id: 'j2', track: ref(lib[3]), status: 'downloading', percent: 42 },
  ],
  'burn:list': [],
  'burn:drives': [],
  'settings:get': {},
  'users:list': [{ id: 1, name: 'Casa', avatar: null, color: null }],
  'users:current': 1,
  'device:whoami': { admin: false, user: 1 },
  'rec:suggest': sug,
  'yt:charts': lib.slice(1, 7).map(ref),
  'rec:onboard': [],
  'app:updStatus': { state: 'idle' },
  'backup:list': [],
  'cd:list': [],
  'trends:get': lib.slice(1, 7).map((t) => ({ ...ref(t), niche: false, score: 80 })),
  'trends:refresh': lib.slice(1, 7).map((t) => ({ ...ref(t), niche: false, score: 80 })),
  'player:state': null,
  'app:info': { version: '9.9.9-test' },
  'remote:prefs:get': {},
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

const prof = `${process.env.TEMP}\\mh-resp-${Date.now()}`;
const chrome = spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', [
  `--remote-debugging-port=9236`, `--user-data-dir=${prof}`, '--no-first-run',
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
    try { pages = await (await fetch('http://127.0.0.1:9236/json')).json(); } catch {}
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
    if (d.method === 'Log.entryAdded' && d.params?.entry?.level === 'error') errors.push('err: ' + String(d.params.entry.text).slice(0, 160));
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

  // Overflow VERO: elementi visibili la cui bbox supera il viewport, ESCLUSI
  // quelli dentro container con overflow-x scroll/auto intenzionale (shelf,
  // hscroll) e dentro overflow hidden (bgfx/hero) — quelli sono by design.
  const probe = async (name) => {
    const m = await ev(`JSON.stringify((() => {
      const vw = innerWidth;
      const clippedBy = (e) => {
        for (let p = e.parentElement; p; p = p.parentElement) {
          const cs = getComputedStyle(p);
          if (cs.overflowX === 'auto' || cs.overflowX === 'scroll' || cs.overflowX === 'hidden') return p.className?.toString().slice(0, 40) + '|' + cs.overflowX;
        }
        return null;
      };
      const bad = [];
      for (const e of document.querySelectorAll('body *')) {
        const r = e.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        if (r.right <= vw + 2 && r.left >= -2) continue;
        if (!e.checkVisibility()) continue;
        const clip = clippedBy(e);
        if (clip) continue; // dentro un contenitore che scrolla o taglia: by design
        bad.push({
          tag: e.tagName.toLowerCase(),
          cls: String(e.className?.baseVal ?? e.className).slice(0, 60),
          over: Math.round(r.right - vw),
          txt: (e.childNodes.length <= 2 ? e.textContent : '').trim().slice(0, 35),
        });
      }
      const imgs = [...document.images];
      const broken = imgs.filter(i => i.complete && i.naturalWidth === 0 && i.src).length;
      return { vw, ovx: document.documentElement.scrollWidth > vw + 2, badN: bad.length, bad: bad.slice(0, 6), imgs: imgs.length, broken };
    })())`);
    console.log(`  ${name}: ${m}`);
    return shot(name);
  };

  const screens = ['home', 'stations', 'search', 'library', 'playlists', 'cd', 'trends', 'assistant', 'downloads', 'settings'];
  const pass = async (label, w, h, mobile = true) => {
    console.log(`\n===== ${label} ${w}x${h} =====`);
    await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });
    for (let i = 0; i < 40; i++) { if (await ev('!!window.__app').catch(() => false)) break; await sleep(300); }
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: mobile ? 3 : 1, mobile });
    await send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
    await sleep(2500);
    await ev(`__app.getState().nav('home'); 'ok'`);
    await sleep(400);
    await ev(`(() => { const s = __app.getState(); const t = s.library[0]; if (t && !s.player.current) s.play(t, s.library); return 'ok'; })()`);
    await sleep(300);
    for (const s of screens) {
      await ev(`__app.getState().nav('${s}'); 'ok'`);
      await sleep(1100);
      await probe(`${label}-${s}`);
    }
    // StatsView (dalla home)
    await ev(`__app.getState().nav('home'); 'ok'`);
    await sleep(600);
    await ev(`[...document.querySelectorAll('button')].find(b => (b.title||'').includes('statistiche di ascolto'))?.click(); 'ok'`);
    await sleep(1500);
    await probe(`${label}-statsview`);
    await ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Indietro' || (b.title||'') === 'Indietro')?.click(); 'ok'`);
    await sleep(400);
    // NowPlaying espansa
    await ev(`[...document.querySelectorAll('.app-main [role="button"], .app-shell [role="button"]')].find(b => b.className.includes('min-w-0'))?.click(); 'ok'`);
    await sleep(1100);
    await probe(`${label}-nowplaying`);
    await ev(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); 'ok'`);
    await sleep(400);
    // Pannello coda
    await ev(`[...document.querySelectorAll('button')].find(b => (b.title||'').includes('coda') || (b.title||'').includes('Coda'))?.click(); 'ok'`);
    await sleep(500);
    await probe(`${label}-queuepanel`);
  };

  await pass('p360', 360, 740);
  await pass('p390', 390, 844);
  await pass('land740', 740, 360, true);
  await pass('tablet768', 768, 1024, false);
  await pass('desk1366', 1366, 900, false);

  console.log('\n===== console/pageerror =====');
  const uniq = [...new Set(errors)];
  console.log(uniq.length ? uniq.slice(0, 20).join('\n') : '(pulito)');
  console.log(`\nScreenshot in ${SHOTS}`);
} finally {
  chrome.kill();
  srv.close();
}
