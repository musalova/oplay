// Misura i costi di rete reali delle fonti usate dal motore stazioni
process.env.NODE_ENV = 'production';
// userData fake per non toccare il db vero: le fonti leggono getDb() però —
// quindi questo test gira solo se inizializziamo un db minimo. Più semplice:
// misuriamo le fetch crude degli stessi endpoint.
const artists = ['Queen','Eros Ramazzotti','Fabri Fibra','HUGEL','Pink Floyd'];
const t0 = Date.now();
const el = () => ((Date.now()-t0)/1000).toFixed(1);
for (const a of artists) {
  const t1 = Date.now();
  const r = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(a)}&entity=musicArtist&limit=3`,{signal:AbortSignal.timeout(10000)});
  const j = await r.json();
  console.log(`itunes ${a}: ${((Date.now()-t1)/1000).toFixed(2)}s genre=${j.results?.[0]?.primaryGenreName ?? '-'} — totale ${el()}s`);
}
// musicbrainz: costo singolo
const t2 = Date.now();
const r2 = await fetch(`https://musicbrainz.org/ws/2/artist/?query=${encodeURIComponent('artist:"Queen"')}&fmt=json&limit=1`,{headers:{'User-Agent':'OPLAY/1.0 (github.com/musalova/oplay)'}});
await r2.json();
console.log(`musicbrainz singolo: ${((Date.now()-t2)/1000).toFixed(2)}s (+ serializzazione 1.1s/req nel motore)`);
// deezer
const t3 = Date.now();
const r3 = await fetch(`https://api.deezer.com/artist/13/top?limit=10`);
await r3.json();
console.log(`deezer artist top: ${((Date.now()-t3)/1000).toFixed(2)}s`);
