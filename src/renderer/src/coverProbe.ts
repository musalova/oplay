// Sonda e cache delle copertine ad alta risoluzione per le superfici NON-DOM
// (MediaSession lockscreen/auto/overlay Windows, notifica nativa Android):
// lì non c'è la catena onError di CoverImg, serve decidere prima quale URL
// spingere. La sonda carica l'immagine e ne legge le dimensioni naturali —
// il placeholder grigio 120×90 di YouTube (200 anche quando il maxres manca)
// viene riconosciuto e scartato.
// Cache PER-VIDEO: la disponibilità del maxres è una proprietà stabile del
// video, non del momento — una sonda per videoId per tutta la sessione.
import { buildChain, isGsThumb, YT_PLACEHOLDER_W, YT_PLACEHOLDER_H } from './coverChain';

const cache = new Map<string, string>(); // videoId|src → URL copertina hi-res verificata
const inflight = new Map<string, Promise<string | undefined>>(); // dedup sonde parallele (effect su videoId+playing)

export function probeImage(url: string, timeoutMs = 4000): Promise<{ w: number; h: number } | null> {
  return new Promise((resolve) => {
    const img = new Image();
    const to = setTimeout(() => { img.src = ''; done(null); }, timeoutMs);
    const done = (r: { w: number; h: number } | null) => { clearTimeout(to); resolve(r); };
    img.onload = () => done({ w: img.naturalWidth, h: img.naturalHeight });
    img.onerror = () => done(null);
    img.src = url;
  });
}

function keyOf(src: string | undefined, videoId: string | undefined): string {
  return videoId && !videoId.includes(':') ? videoId : (src ?? '');
}

// Art hi-res sincrona SE già verificata in questa sessione — altrimenti
// undefined e il caller usa la thumbnail base (mq) senza attendere.
export function cachedLargeArt(src: string | undefined, videoId: string | undefined): string | undefined {
  return cache.get(keyOf(src, videoId));
}

// Risolve la copertina più grande reale: escalation della catena large,
// sonda solo il primo candidato (maxres o gs-w1080) e ricade sulla src base
// se è placeholder/irraggiungibile. Il risultato è cachato per videoId.
// Niente sonda per data:/blob:/media: — sono già locali e definitive.
export async function resolveLargeArt(src: string | undefined, videoId?: string): Promise<string | undefined> {
  if (!src) return undefined;
  if (/^(data|blob|media):/.test(src) || src.startsWith('/')) return src;
  const key = keyOf(src, videoId);
  const hit = cache.get(key);
  if (hit) return hit;
  const pend = inflight.get(key);
  if (pend) return pend;
  const p = doResolve(src, videoId, key).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

async function doResolve(src: string, videoId: string | undefined, key: string): Promise<string | undefined> {
  void videoId;
  const chain = buildChain(src, videoId, { large: true });
  const hi = chain[0];
  let art = src;
  if (hi && hi !== src) {
    const dim = await probeImage(hi);
    // Placeholder ytimg: dimensioni minime fisse. Per gs-w1080 il server
    // risponde col file richiesto o errore — la sonda onerror basta.
    if (dim && (dim.w > YT_PLACEHOLDER_W || dim.h > YT_PLACEHOLDER_H || isGsThumb(hi))) art = hi;
  }
  if (key) cache.set(key, art);
  return art;
}

// Solo test.
export function clearArtCache(): void { cache.clear(); }
