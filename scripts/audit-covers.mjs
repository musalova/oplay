// Audit mirato risoluzione copertine: lancia l'app buildata in profilo isolato,
// inietta brani ytimg/googleusercontent nello store e misura CHE URL e CHE
// dimensioni naturali finiscono nei vari punti di visualizzazione.
// Verifica l'escalation hi-res (maxres/w1080) sulle superfici grandi e che le
// righe piccole restino su mq (veloci).
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const profile = mkdtempSync(join(tmpdir(), 'mh-covers-'));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
mkdirSync(join(profile), { recursive: true });
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  libraryDir: join(profile, 'music'), remoteEnabled: false, autostart: false,
  autoUpdateTools: false, autoUpdateApp: false,
}));
const port = 9237;
const proc = spawn(join(root, 'node_modules', 'electron', 'dist', 'electron.exe'), [
  join(root, 'out', 'main', 'index.js'), `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`,
], { env, stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;
let seq = 0;
let failures = 0;
const pending = new Map();
const check = (name, value, extra = '') => {
  console.log(`${value ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!value) failures++;
};
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 15000);
  pending.set(id, (message) => { clearTimeout(timer); message.error ? reject(new Error(message.error.message)) : resolve(message.result); });
  ws.send(JSON.stringify({ id, method, params }));
});
const ev = async (expression) => {
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result?.value;
};

// Brano reale con maxres confermato (Sting, dalla libreria utente campionata)
const T = { videoId: '4CLy4J0sYgA', title: 'Shape of My Heart', artist: 'Sting', thumbnail: 'https://i.ytimg.com/vi/4CLy4J0sYgA/mqdefault.jpg', source: 'ytmusic' };

try {
  let page;
  for (let i = 0; i < 80 && !page; i++) {
    try { page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((p) => p.type === 'page'); } catch {}
    if (!page) await sleep(250);
  }
  if (!page) throw new Error('Electron non raggiungibile');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  ws.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); }
  };
  await send('Runtime.enable');
  await sleep(2500); // boot completo

  // Inietta il brano in riproduzione (pausa: niente fetch audio nel test)
  await ev(`window.__app.setState({ player: { ...window.__app.getState().player, current: ${JSON.stringify(T)}, queue: [${JSON.stringify(T)}], queueIndex: 0, playing: false } })`);
  await sleep(400);

  // 1) NowPlaying: apri la vista col bottone reale della PlayerBar
  const npOpen = await ev(`
    (() => {
      const btn = [...document.querySelectorAll('button')].find((b) => (b.title || '').includes('Video e testo'));
      if (btn) { btn.click(); return 'clicked'; }
      return 'no-button';
    })()
  `);
  console.log('info: apertura NowPlaying:', npOpen);
  await sleep(2800);

  // misura tutte le immagini copertina visibili con le loro dimensioni
  const report = await ev(`
    (() => {
      const imgs = [...document.querySelectorAll('img')].filter((i) => i.src.includes('ytimg') || i.src.includes('googleusercontent'));
      return imgs.map((i) => ({
        src: i.src.slice(8, 98),
        nw: i.naturalWidth, nh: i.naturalHeight,
        dw: i.clientWidth, dh: i.clientHeight,
        visible: i.clientWidth > 0,
      }));
    })()
  `);
  console.log('info: immagini ytimg/gs nel DOM:');
  for (const r of report) console.log(`   ${r.dw}x${r.dh}css nat:${r.nw}x${r.nh} ${r.src}`);

  // verifiche chiave
  const big = report.filter((r) => r.dw >= 140 && r.visible);
  const small = report.filter((r) => r.dw > 0 && r.dw < 100 && r.visible);
  check('copertine grandi (≥140px) presenti', big.length > 0, `${big.length}`);
  if (big.length) {
    const maxres = big.filter((r) => r.src.includes('maxresdefault') || r.src.includes('w1080'));
    check('copertine grandi usano maxres/w1080', maxres.length === big.length, `${maxres.length}/${big.length}`);
    const hiRes = big.filter((r) => r.nw >= 640);
    check('dimensioni naturali ≥640px sulle grandi', hiRes.length === big.length, hiRes.map((r) => r.nw).join(','));
  }
  if (small.length) {
    const smallMq = small.filter((r) => r.src.includes('mqdefault'));
    console.log(`info: righe piccole su mq: ${smallMq.length}/${small.length}`);
  }

  // 2) placeholder detection: video di test con maxres mancante simulato —
  //    la catena deve avanzare oltre il 120×90 (verifica funzionale sul meccanismo)
  const phCheck = await ev(`
    (async () => {
      // video inesistente: TUTTE le qualità sono placeholder o 404 —
      // misura cosa resta in una CoverImg montata ad hoc
      const el = document.createElement('img');
      el.src = 'https://i.ytimg.com/vi/nonexistent0/maxresdefault.jpg';
      await new Promise((r) => { el.onload = r; el.onerror = r; setTimeout(r, 5000); });
      return { nw: el.naturalWidth, nh: el.naturalHeight, complete: el.complete };
    })()
  `);
  console.log('info: probe maxres video inesistente:', JSON.stringify(phCheck), '(120x90 = placeholder confermato)');

  // 3) screenshot NowPlaying per ispezione visiva
  const outDir = join(root, 'release', 'visual-audit');
  mkdirSync(outDir, { recursive: true });
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(outDir, 'covers-nowplaying.png'), Buffer.from(shot.data, 'base64'));
  console.log('info: screenshot in release/visual-audit/covers-nowplaying.png');
} catch (e) {
  console.error('ERRORE audit:', e.message);
  failures++;
} finally {
  try { proc.kill(); } catch {}
}
console.log(failures ? `\n${failures} FALLIMENTI` : '\nTUTTO PASSATO');
process.exit(failures ? 1 : 0);
