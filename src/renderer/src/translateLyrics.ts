// Traduzione dei testi in italiano — endpoint Google Translate gratuito
// (client=gtx, nessuna chiave: stessa filosofia zero-config di LRCLIB/Deezer).
// L'endpoint risponde con Access-Control-Allow-Origin * e la CSP del renderer
// apre connect-src a https: — il percorso è UNO SOLO per desktop, telefono
// pairato e telefono autonomo: niente canale IPC/HTTP dedicato, i PC vecchi
// non c'entrano e la parità è strutturale. Su Android le richieste passano da
// mhFetch (CapacitorHttp nativo), altrove dalla fetch del browser.
//
// Strategia: le righe si uniscono con '\n' in un testo unico — Google preserva
// le newline nella traduzione (verificato sul campo) e il contesto di frasi
// vicine migliora la qualità rispetto alla riga singola. Se il conteggio delle
// righe in uscita non pareggia (segmentazione anomala), si ripiega sulla
// traduzione riga-per-riga con concorrenza limitata.
//
// Cache content-addressed (hash delle righe+lingua) in memoria + localStorage:
// il testo di un brano non cambia mai, quindi la traduzione è eterna — sul 4G
// non si ripaga mai due volte la stessa canzone. Non è namespacizzata per
// utente: il contenuto è il testo del brano, non un dato del profilo.

export interface LyricTranslation {
  lines: string[]; // 1:1 con le righe in ingresso — mai una di più o di meno
  lang: string;    // lingua rilevata del testo originale ('it' = già italiano)
}

const TARGET = 'it';
const CHUNK_CHARS = 3500;  // sotto il cap prudente di Google (~5000): i testi lunghi si spezzano su bordo riga
const LS_KEY = 'mh-lyrtrans-cache';
const LS_CAP = 80;         // brani persistiti (~130KB): FIFO per data, la cache è un acceleratore
const CONCURRENCY = 4;     // fallback per-riga: mai una raffica parallela sul 4G

interface CacheRow { l: string[]; g: string; at: number }
type CacheShape = Record<string, CacheRow>;

const mem = new Map<string, LyricTranslation>();

// Hash FNV-1a: la chiave è solo un indice di cache, non serve crittografia
function hashOf(lines: string[], target: string): string {
  let h = 0x811c9dc5;
  const s = `${target}\n${lines.join('\n')}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

function lsRead(): CacheShape {
  try { return JSON.parse(localStorage.getItem(LS_KEY) ?? '{}') as CacheShape; }
  catch { return {}; }
}

function cacheGet(key: string): LyricTranslation | null {
  const m = mem.get(key);
  if (m) return m;
  const row = lsRead()[key];
  if (!row || !Array.isArray(row.l)) return null;
  const v = { lines: row.l, lang: row.g ?? '' };
  mem.set(key, v);
  return v;
}

function cacheSet(key: string, v: LyricTranslation): void {
  mem.set(key, v);
  try {
    const all = lsRead();
    all[key] = { l: v.lines, g: v.lang, at: Date.now() };
    const rows = Object.entries(all);
    if (rows.length > LS_CAP) {
      rows.sort((a, b) => a[1].at - b[1].at);
      for (const [k] of rows.slice(0, rows.length - LS_CAP)) delete all[k];
    }
    localStorage.setItem(LS_KEY, JSON.stringify(all));
  } catch { /* quota piena: resta la cache in memoria */ }
}

// Solo test: svuota entrambe le cache
export function lyricTranslateCacheReset(): void {
  mem.clear();
  try { localStorage.removeItem(LS_KEY); } catch { /* */ }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

// La fetch di piattaforma: mhFetch copre Android nativo (CapacitorHttp) e il
// relay cloud dei browser; altrove è la fetch standard. Import dinamico come
// in deezerDirect — il modulo resta caricabile nei test con un mock semplice.
async function netFetch(): Promise<FetchLike> {
  try {
    const { mhFetch } = await import('./direct');
    return (input, init) => mhFetch(input, init);
  } catch {
    return (input, init) => fetch(input, init);
  }
}

// Risposta gtx: [[[tradotto, originale, ...], ...], null, '<lingua rilevata>', ...]
// I segmenti si concatenano col solo campo [0]: le newline viaggiano dentro i segmenti.
function parseGtx(data: unknown): { text: string; lang: string } | null {
  if (!Array.isArray(data) || !Array.isArray(data[0])) return null;
  let text = '';
  for (const seg of data[0] as unknown[]) {
    if (Array.isArray(seg) && typeof seg[0] === 'string') text += seg[0];
  }
  return { text, lang: typeof data[2] === 'string' ? (data[2] as string) : '' };
}

async function gtxRequest(text: string, target: string, f: FetchLike): Promise<{ text: string; lang: string } | null> {
  try {
    const r = await f(
      `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(target)}&dt=t`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: `q=${encodeURIComponent(text)}`,
        signal: AbortSignal.timeout(12_000),
      },
    );
    if (!r.ok) return null;
    return parseGtx(await r.json());
  } catch {
    return null;
  }
}

// Fallback riga-per-riga: righe identiche tradotte una volta sola, concorrenza
// limitata. Una riga che fallisce resta in originale — il testo parziale è
// sempre meglio di niente, l'allineamento 1:1 è comunque garantito.
async function perLine(lines: string[], target: string, f: FetchLike): Promise<{ lines: string[]; lang: string } | null> {
  const uniq = [...new Set(lines.filter((l) => l.trim()))];
  const done = new Map<string, string>();
  let lang = '';
  let anyOk = false;
  for (let i = 0; i < uniq.length; i += CONCURRENCY) {
    const batch = uniq.slice(i, i + CONCURRENCY);
    const rs = await Promise.all(batch.map((l) => gtxRequest(l, target, f)));
    rs.forEach((r, k) => {
      if (r) {
        anyOk = true;
        if (!lang && r.lang) lang = r.lang;
        done.set(batch[k], r.text.trim() || batch[k]);
      }
    });
  }
  if (!anyOk) return null;
  return { lines: lines.map((l) => done.get(l) ?? l), lang };
}

// Traduce `lines` in `target` (default italiano) mantenendo l'allineamento 1:1.
// null = traduzione impossibile ORA (offline, errore remoto): la UI offre retry.
export async function translateLines(lines: string[], target = TARGET): Promise<LyricTranslation | null> {
  if (!lines.length || lines.every((l) => !l.trim())) return null;
  const key = hashOf(lines, target);
  const hit = cacheGet(key);
  if (hit) return hit;
  const f = await netFetch();

  // Spezza su bordo riga: nessun chunk supera CHUNK_CHARS caratteri
  const chunks: { start: number; lines: string[] }[] = [];
  let cur: string[] = [];
  let len = 0;
  let start = 0;
  for (const line of lines) {
    if (cur.length && len + line.length + 1 > CHUNK_CHARS) {
      chunks.push({ start, lines: cur });
      start += cur.length;
      cur = [];
      len = 0;
    }
    cur.push(line);
    len += line.length + 1;
  }
  if (cur.length) chunks.push({ start, lines: cur });

  const out: string[] = new Array(lines.length);
  let lang = '';
  for (const c of chunks) {
    const r = await gtxRequest(c.lines.join('\n'), target, f);
    if (!r) return null; // rete/endpoint giù: tutto o niente, mai mezzi chunk in cache
    if (!lang && r.lang) lang = r.lang;
    const got = r.text.replace(/\r/g, '').split('\n');
    if (got.length === c.lines.length) {
      got.forEach((g, k) => { out[c.start + k] = g; });
    } else {
      // Segmentazione anomala (righe fuse/divise): il blocco si ripiega sulla
      // traduzione per-riga — costa di più ma è il percorso raro.
      const fb = await perLine(c.lines, target, f);
      if (!fb) return null;
      if (!lang && fb.lang) lang = fb.lang;
      fb.lines.forEach((g, k) => { out[c.start + k] = g; });
    }
  }
  const res: LyricTranslation = { lines: out.map((l, i) => (typeof l === 'string' && l.trim() ? l : lines[i])), lang };
  cacheSet(key, res);
  return res;
}
