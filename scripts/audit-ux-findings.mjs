// Regressione runtime dei fix UX (profilo isolato temporaneo):
// 1. dislike del brano in riproduzione = avanzamento di UN brano, non due
// 2. drag&drop coda: spostamenti multi-posizione corretti (tracciamento per identità)
// 3. Search vergine: niente empty state "Cerca la tua musica" sotto Sfoglia
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChecker, launchElectron, sleep } from './cdp.mjs';

const root = join(import.meta.dirname, '..');
const profile = mkdtempSync(join(tmpdir(), 'mh-uxaudit-'));
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  libraryDir: join(profile, 'music'), remoteEnabled: false, autostart: false,
  autoUpdateTools: false, autoUpdateApp: false,
}));
const checker = createChecker();
const check = checker.check;
const { proc, cdp } = await launchElectron({ root, userDataDir: profile });
const errors = cdp.exceptions;
// ev "soft" storico di questo audit: 'ERR: ...' su eccezione, undefined se
// l'espressione non ritorna valore — replicato da evSoft, non da ev.
const ev = (e) => cdp.evSoft(e, { fallback: 'undefined' });
await sleep(4000);

// TEST 1: dislike = singolo avanzamento (la logica del bottone ora è SOLO dislike)
const t1 = await ev(`(() => {
  const app = window.__app;
  if (!app) return null;
  const mk = (n) => ({ videoId: 'test' + n, title: 'Brano' + n, artist: 'Artista', source: 'ytmusic' });
  const q = [mk(1), mk(2), mk(3), mk(4)];
  app.getState().play(q[0], q, 0);
  app.getState().dislike(q[0]);
  return { cur: app.getState().player.current?.title, len: app.getState().player.queue.length };
})()`);
check('dislike avanza di UN brano (Brano2)', t1?.cur === 'Brano2' && t1?.len === 3, JSON.stringify(t1));

// TEST 2: drag coda per identità — replay della NUOVA logica di QueuePanel
const t2 = await ev(`(() => {
  const app = window.__app;
  const mk = (n) => ({ videoId: 'qd' + n, title: 'Q' + n, artist: 'A', source: 'ytmusic' });
  const q = [mk(1), mk(2), mk(3), mk(4), mk(5)];
  app.getState().play(q[0], q, 0);
  const dragItem = q[2]; // Q3, tracciato per identità
  const step = (ord) => {
    const player = app.getState().player;
    const to = ord.indexOf(dragItem);
    const from = player.queue.indexOf(dragItem);
    if (to >= 0 && from >= 0 && from !== to) app.getState().moveQueue(from, to);
  };
  step([q[0], q[1], q[3], q[2], q[4]]);
  step([q[0], q[1], q[3], q[4], q[2]]);
  return app.getState().player.queue.map((t) => t.title).join(',');
})()`);
check('drag multi-posizione arriva in fondo (Q1,Q2,Q4,Q5,Q3)', t2 === 'Q1,Q2,Q4,Q5,Q3', t2);

// TEST 3: Search vergine — niente empty state duplicato
await ev(`window.__app.getState().nav('search')`);
await sleep(1500);
const t3 = await ev(`(() => {
  const t = document.body.innerText;
  return { emptyCerca: t.includes('Cerca la tua musica'), sfoglia: t.includes('Sfoglia tutto') };
})()`);
check('Search vergine: Sfoglia senza empty duplicato', t3?.sfoglia === true && t3?.emptyCerca === false, JSON.stringify(t3));

// TEST 4: nessun errore console navigando tutte le schermate
for (const scr of ['home', 'search', 'library', 'playlists', 'stations', 'cd', 'downloads', 'settings']) {
  await ev(`window.__app.getState().nav('${scr}')`);
  await sleep(900);
}
check('navigazione schermate senza eccezioni', errors.length === 0, errors.slice(0, 3).join(' | '));

cdp.close();
proc.kill();
process.exit(checker.failures ? 1 : 0);
