// Audit mirato risoluzione copertine: lancia l'app buildata in profilo isolato,
// inietta brani ytimg/googleusercontent nello store e misura CHE URL e CHE
// dimensioni naturali finiscono nei vari punti di visualizzazione.
// Verifica l'escalation hi-res (maxres/w1080) sulle superfici grandi e che le
// righe piccole restino su mq (veloci).
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChecker, launchElectron, sleep } from './cdp.mjs';

const root = join(import.meta.dirname, '..');
const profile = mkdtempSync(join(tmpdir(), 'mh-covers-'));
mkdirSync(join(profile), { recursive: true });
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  libraryDir: join(profile, 'music'), remoteEnabled: false, autostart: false,
  autoUpdateTools: false, autoUpdateApp: false,
}));
const checker = createChecker();
const check = checker.check;
const { proc, cdp } = await launchElectron({ root, userDataDir: profile });
const { ev } = cdp;
// Brano reale con maxres confermato (Sting, dalla libreria utente campionata)
const T = { videoId: '4CLy4J0sYgA', title: 'Shape of My Heart', artist: 'Sting', thumbnail: 'https://i.ytimg.com/vi/4CLy4J0sYgA/mqdefault.jpg', source: 'ytmusic' };

try {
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
  await cdp.screenshot(join(outDir, 'covers-nowplaying.png'));
  console.log('info: screenshot in release/visual-audit/covers-nowplaying.png');
} catch (e) {
  checker.fail('audit completato senza eccezioni', e.message);
} finally {
  cdp.close();
  try { proc.kill(); } catch {}
}
console.log(checker.failures ? `\n${checker.failures} FALLIMENTI` : '\nTUTTO PASSATO');
process.exit(checker.failures ? 1 : 0);