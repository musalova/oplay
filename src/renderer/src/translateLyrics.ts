// Traduzione dei testi in italiano — endpoint Google Translate gratuito
// (client=gtx, nessuna chiave: stessa filosofia zero-config di LRCLIB/Deezer).
// L'endpoint risponde con Access-Control-Allow-Origin * e la CSP del renderer
// apre connect-src a https: — il percorso è UNO SOLO per desktop, telefono
// pairato e telefono autonomo: niente canale IPC/HTTP dedicato, i PC vecchi
// non c'entrano e la parità è strutturale.
//
// REGOLE VITALI (misurate sul campo, dicembre 2026 — NON regredire):
// 1. MAI mhFetch/CapacitorHttp qui: Google fingerprinta il TLS/HTTP2 dello
//    stack — le richieste OkHttp native prendono 429 "unusual traffic" SEMPRE
//    (emulatore e telefono vero), mentre la fetch della WebView (Chromium) e
//    dei browser passa. L'endpoint è CORS-aperto, quindi la fetch plain
//    funziona ovunque compreso l'APK: è l'UNICA via corretta.
// 2. Mai cachare traduzioni parziali o identiche all'originale: un rate-limit
//    a metà fallback avvelenerebbe la cache PER SEMPRE (il contenuto è la
//    chiave — una voce sbagliata non scade mai). I fallimenti non si cachano.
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
const LS_KEY = 'mh-lyrtrans-cache-v2'; // v1 avvelenata dal fallback parziale sui device colpiti dal 429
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

// La fetch GIUSTA è quella della piattaforma browser/WebView: il fingerprint
// TLS di Chromium è indistinguibile da un browser vero (regola 1 in testa).
// Injection minima per i test offline — in produzione è sempre la fetch nativa.
type FetchImpl = typeof fetch;
let fetchForTests: FetchImpl | null = null;
export function __setTranslateFetchForTests(f: FetchImpl | null): void { fetchForTests = f; }
const netFetch = (): FetchImpl => fetchForTests ?? ((input, init) => fetch(input as RequestInfo, init));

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
// limitata. Tutto o niente: se anche UNA riga fallisce il blocco intero è
// fallito — mezze traduzioni cachate sono peggio di niente (regola 2 in testa).
async function perLine(lines: string[], target: string, f: FetchLike): Promise<{ lines: string[]; lang: string } | null> {
  const uniq = [...new Set(lines.filter((l) => l.trim()))];
  const done = new Map<string, string>();
  let lang = '';
  for (let i = 0; i < uniq.length; i += CONCURRENCY) {
    const batch = uniq.slice(i, i + CONCURRENCY);
    const rs = await Promise.all(batch.map((l) => gtxRequest(l, target, f)));
    if (rs.some((r) => !r)) return null;
    rs.forEach((r, k) => {
      if (!lang && r!.lang) lang = r!.lang;
      done.set(batch[k], r!.text.trim() || batch[k]);
    });
  }
  return { lines: lines.map((l) => done.get(l) ?? l), lang };
}

// Guardia anti-avvelenamento: se la lingua rilevata NON è quella di destinazione
// e nessuna riga significativa è cambiata, la "traduzione" è fasulla (risposta
// d'abuso/intercettazione) — meglio un null ritentabile che una voce eterna.
function isPoisoned(lines: string[], out: string[], lang: string, target: string): boolean {
  if (!lang || lang === target) return false;
  let meaningful = 0;
  let unchanged = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!/[a-zA-Zà-ü]{3,}/.test(lines[i])) continue; // adlib/punteggiatura: non contano
    meaningful++;
    if ((out[i] ?? '') === lines[i]) unchanged++;
  }
  return meaningful > 0 && unchanged === meaningful;
}

// Traduce `lines` in `target` (default italiano) mantenendo l'allineamento 1:1.
// null = traduzione impossibile ORA (offline, errore remoto): la UI offre retry.
export async function translateLines(lines: string[], target = TARGET): Promise<LyricTranslation | null> {
  if (!lines.length || lines.every((l) => !l.trim())) return null;
  const key = hashOf(lines, target);
  const hit = cacheGet(key);
  if (hit) return hit;
  const f = netFetch();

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
  const mapped = out.map((l, i) => (typeof l === 'string' && l.trim() ? l : lines[i]));
  if (isPoisoned(lines, mapped, lang, target)) return null;
  const res: LyricTranslation = { lines: mapped, lang };
  cacheSet(key, res);
  return res;
}
