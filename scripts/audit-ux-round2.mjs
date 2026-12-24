// Regressione round 2: contesto stazione al play di riga + apertura NowPlaying.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChecker, launchElectron, sleep } from './cdp.mjs';

const root = join(import.meta.dirname, '..');
const profile = mkdtempSync(join(tmpdir(), 'mh-ux2-'));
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

// TEST 1: play di una riga (radio=true) con stazione aperta → ctx della stazione aperta
const t1 = await ev(`(() => {
  const app = window.__app;
  app.getState().openStation({ kind: 'station', id: 'jazz' });
  const mk = (n) => ({ videoId: 'st' + n, title: 'S' + n, artist: 'A', source: 'ytmusic' });
  const q = [mk(1), mk(2)];
  app.getState().play(q[0], q, undefined, true); // come TrackRow radio in StationDetail
  const ctx1 = app.getState().player.stationCtx;
  // scenario 2: nessuna stazione aperta ma ctx precedente → conservato
  app.getState().openStation(null);
  app.getState().play(q[1], q, undefined, true);
  const ctx2 = app.getState().player.stationCtx;
  return { ctx1, ctx2 };
})()`);
check('play riga in stazione aperta → station: jazz', t1?.ctx1 === 'station:jazz', JSON.stringify(t1));
check('senza stazione aperta → ctx precedente conservato', t1?.ctx2 === 'station:jazz', JSON.stringify(t1));

// TEST 2: nessuna eccezione navigando le schermate dopo i fix
for (const scr of ['home', 'library', 'playlists', 'stations']) {
  await ev(`window.__app.getState().nav('${scr}')`);
  await sleep(700);
}
check('nessuna eccezione post-fix', errors.length === 0, errors.slice(0, 2).join('|'));

cdp.close();
proc.kill();
process.exit(checker.failures ? 1 : 0);
