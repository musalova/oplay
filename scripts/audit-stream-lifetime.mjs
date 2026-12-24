// Validazione cruciale: un brano INTERO in riproduzione naturale (no skip) —
// il test definitivo del "si ferma a metà". Misura buffer, stalli, morti.
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, cpSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { launchElectron, sleep } from './cdp.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const userDir = mkdtempSync(join(tmpdir(), 'mh-ft-'));
mkdirSync(join(userDir, 'data'), { recursive: true });
for (const f of ['masterhype.db', 'masterhype.db-wal', 'masterhype.db-shm']) {
  try { cpSync(join(process.env.APPDATA, 'oplay', 'data', f), join(userDir, 'data', f)); } catch {}
}
try { cpSync(join(process.env.APPDATA, 'oplay', 'settings.json'), join(userDir, 'settings.json')); } catch {}
const { proc, cdp } = await launchElectron({ root, userDataDir: userDir });
// ev storico: 'EXC ...' su eccezione invece di lanciare (il polling dello
// stato non deve abortire la misura).
const ev = async (expr) => {
  try { return await cdp.ev(expr); } catch (e) { return 'EXC ' + String(e?.message ?? e).slice(0, 300); }
};
await sleep(4500);// niente crossfade: voglio il passaggio naturale netto a fine brano
await ev(`window.__app.getState().setPrefs({ crossfade: false })`);
const queue = [
  { videoId: 'dQw4w9WgXcQ', artist: 'Rick Astley', title: 'Never Gonna Give You Up' },
  { videoId: '60ItHLz5WEA', artist: 'Ed Sheeran', title: 'Shape of You' },
];
await ev(`window.__app.getState().play(${JSON.stringify(queue[0])}, ${JSON.stringify(queue)}, 0, false)`);
const t0 = Date.now();
let stalls = 0, maxT = 0, frozeAt = -1, lastT = -1, sameCount = 0, completed = false, advanced = false;
for (let i = 0; i < 140; i++) {
  await sleep(2000);
  const st = await ev(`(() => {
    const s = window.__app.getState();
    const p = s.player;
    const els = [...document.querySelectorAll('audio')];
    const a = els.find((x) => x.dataset.vid === p.current?.videoId) ?? els.find((x) => x.src);
    let bufEnd = 0;
    try { if (a?.buffered?.length) bufEnd = a.buffered.end(a.buffered.length - 1); } catch {}
    return { idx: p.queueIndex, playing: p.playing, t: a?.currentTime ?? -1, dur: a?.duration ?? 0, paused: a?.paused, err: a?.error?.code ?? 0, buf: bufEnd };
  })()`);
  if (!st) continue;
  const elapsed = (Date.now() - t0) / 1000;
  if (st.idx === 1) { advanced = true; console.log(`[${elapsed | 0}s] AVANZAMENTO NATURALE a idx=1 — brano 1 completato`); break; }
  if (st.t === lastT && st.playing && !st.paused && st.t > 0) { sameCount++; if (sameCount >= 4) { frozeAt = st.t; console.log(`[${elapsed | 0}s] TEMPO FERMO a t=${st.t.toFixed(1)} playing=true — stallo`); stalls++; sameCount = 0; } }
  else sameCount = 0;
  lastT = st.t;
  maxT = Math.max(maxT, st.t);
  if (i % 10 === 0) console.log(`[${elapsed | 0}s] t=${st.t.toFixed?.(1)}/${st.dur?.toFixed?.(0)} buf→${st.buf?.toFixed?.(0)} playing=${st.playing} paused=${st.paused} err=${st.err}`);
  if (st.dur > 0 && st.t >= st.dur - 1) completed = true;
  if (frozeAt > 0 && stalls >= 2) break;
}
cdp.close();
console.log(`\nFINALE: maxT=${maxT.toFixed(1)} completato=${completed} avanzato=${advanced} stalli=${stalls} freeze=${frozeAt > 0 ? 'a t=' + frozeAt.toFixed(1) : 'mai'}`);
proc.kill();
// L'invariante protetto: il brano deve arrivare in fondo da solo (completato
// o avanzamento naturale al successivo). Un freeze eterno — la regressione
// storica del "si ferma a metà" — non completa mai. Stalli transitori con
// recupero NON falliscono: è il freno intelligente che lavora.
const passInvariant = completed || advanced;
console.log(passInvariant ? 'PASS brano arrivato in fondo in riproduzione naturale' : 'FAIL il brano NON è arrivato in fondo — regressione freeze');
process.exit(passInvariant ? 0 : 1);
