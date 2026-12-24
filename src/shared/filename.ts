// Sanitize dei nomi file — UNICA implementazione (Fase 2.2).
// Prima esistevano copie con regole diverse in downloader, library, burner,
// remoteGuards (upload) e phoneCopySync: stessi titoli producevano nomi
// diversi a seconda del percorso, e nessuna gestiva nomi riservati Windows,
// punti/spazi finali o troncamenti che spezzano coppie surrogate.
//
// Invariante: si applica SOLO a nomi nuovi (download, import, export, burn,
// upload). I file già in libreria non vengono mai rinominati da qui.

export interface SanitizeFilenameOpts {
  /** Lunghezza massima in code point Unicode (mai spezzare un surrogato). */
  maxLength?: number;
  /** Tetto in byte UTF-8: un nome da 120 emoji sforerebbe i 255 byte NTFS. */
  maxBytes?: number;
  /** Restituito se dopo la pulizia non resta nulla. */
  fallback?: string;
}

// Nomi device riservati su Windows, con o senza estensione (CON.mp3 è CON).
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

const utf8Bytes = (s: string): number => {
  let n = 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0) ?? 0;
    n += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
  }
  return n;
};

// Tronca a maxLength code point e maxBytes byte UTF-8, poi ripulisce
// eventuali punti/spazi finali creati dal taglio (Windows li rifiuta/tronca).
function truncate(s: string, maxLength: number, maxBytes: number): string {
  let out = '';
  let bytes = 0;
  let count = 0;
  for (const ch of s) {
    if (count >= maxLength) break;
    const b = utf8Bytes(ch);
    if (bytes + b > maxBytes) break;
    out += ch;
    bytes += b;
    count++;
  }
  return out.replace(/[. ]+$/, '');
}

export function sanitizeFilename(name: string, opts: SanitizeFilenameOpts = {}): string {
  const maxLength = opts.maxLength ?? 120;
  const maxBytes = opts.maxBytes ?? 200;
  const fallback = opts.fallback ?? '';
  // eslint-disable-next-line no-control-regex -- i caratteri di controllo sono proprio ciò che va tolto dai nomi file
  let clean = (name ?? '').replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '').replace(/\s+/g, ' ').trim();
  // Punti finali: "Titolo..." è un nome diverso su NTFS e illeggibile altrove.
  clean = clean.replace(/[. ]+$/, '');
  if (!clean) return fallback;
  // Nome riservato: suffisso "_" sullo stem, estensione preservata.
  const dot = clean.indexOf('.');
  const stem = dot === -1 ? clean : clean.slice(0, dot);
  if (WINDOWS_RESERVED.test(stem.trim())) {
    clean = dot === -1 ? `${clean}_` : `${stem}_${clean.slice(dot)}`;
  }
  const out = truncate(clean, maxLength, maxBytes);
  return out || fallback;
}
