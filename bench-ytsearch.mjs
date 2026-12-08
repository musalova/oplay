import { Innertube } from 'youtubei.js';
const yt = await Innertube.create();
const el = (t) => ((Date.now()-t)/1000).toFixed(2);
// costo ricerca singola — quella che stationQuery fa x2 in parallelo
for (const q of ['rock hits','rock music']) {
  const t = Date.now();
  try {
    const r = await yt.music.search(q, { type: 'song' });
    console.log(`search "${q}": ${el(t)}s — ${r.contents?.length ?? '?'} risultati`);
  } catch(e) { console.log(`search "${q}": ${el(t)}s ERR ${String(e).slice(0,60)}`); }
}
// upNext — costo nel refill
const t2 = Date.now();
try {
  await yt.music.getUpNext('dQw4w9WgXcQ');
  console.log(`upNext: ${el(t2)}s`);
} catch(e) { console.log(`upNext: ${el(t2)}s ERR ${String(e).slice(0,60)}`); }
