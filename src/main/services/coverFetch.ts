// Download copertina ad alta risoluzione per l'embed negli MP3 (main process).
// La thumbnail passata dal renderer è tipicamente mqdefault 320×180: il crop
// quadrato effettivo è 180² e resta nella copertina del file PER SEMPRE —
// lockscreen, autoradio, CD importerati ereditano la sfocatura. Il maxres
// (1280×720, crop effettivo 720²) esiste sulla quasi totalità dei video
// musicali, ma YouTube risponde 200 col placeholder grigio 120×90 quando
// manca: si validano le dimensioni reali del JPEG, non lo status HTTP.

export interface CoverResult {
  data: Buffer;
  width: number;
  height: number;
}

// Dimensioni di un JPEG dal flusso di marker (SOF0-SOF15, esclusi DHT/DAC/RST).
// Puro e testabile: niente dipendenze, niente sharp per un header di 20 byte.
export function jpegSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null; // SOI
  let off = 2;
  while (off + 9 < buf.length) {
    if (buf[off] !== 0xff) { off++; continue; } // padding/scan data: riallinea
    const marker = buf[off + 1];
    // SOF0..SOF15 tranne DHT(0xC4) DAC(0xCC) e RST(0xD0-0xD7): portano le dimensioni
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: buf.readUInt16BE(off + 5), width: buf.readUInt16BE(off + 7) };
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { off += 2; continue; }
    const len = buf.readUInt16BE(off + 2);
    if (len < 2) return null;
    off += 2 + len;
  }
  return null;
}

const YT_PLACEHOLDER = { w: 120, h: 90 };

function ytVidOf(src: string | undefined, videoId: string | undefined): string | undefined {
  const fromSrc = /i\.ytimg\.com\/vi(?:_webp)?\/([^/?]+)\//.exec(src ?? '')?.[1];
  const vid = fromSrc ?? (videoId && !videoId.includes(':') ? videoId : undefined);
  // Niente iniezione di path/query nell'URL sintetizzato
  return vid && /^[\w-]{6,15}$/.test(vid) ? vid : undefined;
}

// Candidati in ordine di preferenza (stessa escalation del renderer):
// ytimg → maxres prima di src; googleusercontent → w1080 prima di src.
export function coverCandidates(src: string | undefined, videoId?: string): string[] {
  const out: string[] = [];
  const push = (u: string | undefined) => { if (u && !out.includes(u)) out.push(u); };
  const vid = ytVidOf(src, videoId);
  if (src && /w\d+-h\d+/.test(src)) push(src.replace(/w\d+-h\d+/, 'w1080-h1080'));
  else if (vid) push(`https://i.ytimg.com/vi/${vid}/maxresdefault.jpg`);
  push(src);
  if (vid) push(`https://i.ytimg.com/vi/${vid}/mqdefault.jpg`);
  return out;
}

// Allowlist host copertine (Fase 1.3): la thumbnail arriva dal client/backup
// e il main la fetchava così com'era — SSRF verso servizi LAN + buffer senza
// tetto. Solo https e host dei cataloghi reali del progetto.
const COVER_HOSTS: ReadonlyArray<RegExp> = [
  /^(?:[a-z0-9-]+\.)?ytimg\.com$/,
  /^(?:[a-z0-9-]+\.)?googleusercontent\.com$/,
  /^(?:[a-z0-9-]+\.)?ggpht\.com$/,
  /^(?:[a-z0-9-]+\.)?dzcdn\.net$/,
  /^(?:[a-z0-9-]+\.)?audius\.co$/,
];
export const MAX_COVER_BYTES = 2_000_000;

export function coverUrlAllowed(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && !u.username && !u.password && (!u.port || u.port === '443')
      && COVER_HOSTS.some((re) => re.test(u.hostname));
  } catch { return false; }
}

// Lettura con tetto: content-length dichiarato oltre il cap → rifiuta senza
// scaricare; altrimenti stream con conteggio (chunked non aggira il cap).
async function readCapped(res: Response, max: number): Promise<Buffer | null> {
  const declared = Number(res.headers?.get?.('content-length') ?? NaN);
  if (Number.isFinite(declared) && declared > max) return null;
  if (!res.body) {
    const data = Buffer.from(await res.arrayBuffer());
    return data.length <= max ? data : null;
  }
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) { try { await reader.cancel(); } catch { /* */ } return null; }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

// Fetch con redirect manuali rivalidati: un host ammesso non deve poter
// rimbalzare il main verso la LAN interna.
async function fetchCoverUrl(url: string, fetchImpl: typeof fetch): Promise<Buffer | null> {
  let cur = url;
  for (let hop = 0; hop <= 3; hop++) {
    if (!coverUrlAllowed(cur)) return null;
    const res = await fetchImpl(cur, { signal: AbortSignal.timeout(10000), redirect: 'manual' });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers?.get?.('location');
      if (!loc) return null;
      cur = new URL(loc, cur).toString();
      continue;
    }
    if (!res.ok) return null;
    return readCapped(res, MAX_COVER_BYTES);
  }
  return null;
}

// Scarica la migliore copertina valida: primo candidato JPEG le cui dimensioni
// non sono il placeholder YouTube. Ritorna undefined se nessuno va bene —
// l'embed è opzionale, l'mp3 si scrive lo stesso.
export async function fetchBestCover(src: string | undefined, videoId?: string, fetchImpl: typeof fetch = fetch): Promise<CoverResult | undefined> {
  for (const url of coverCandidates(src, videoId)) {
    try {
      const data = await fetchCoverUrl(url, fetchImpl);
      if (!data) continue;
      const dim = jpegSize(data);
      if (!dim) continue;
      if (dim.width === YT_PLACEHOLDER.w && dim.height === YT_PLACEHOLDER.h) continue;
      if (dim.width > 4096 || dim.height > 4096 || dim.width * dim.height > 16_000_000) continue; // decode-bomb
      return { data, width: dim.width, height: dim.height };
    } catch { /* timeout/rete: prossimo candidato */ }
  }
  return undefined;
}
