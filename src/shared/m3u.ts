// Export M3U8 — UNICA implementazione (Fase 2.2).
// Prima il builder era copiato in ipc.ts (dialog desktop), handlers.ts
// (headless per i remoti) e remoteApi.ts (telefono, URL YouTube Music):
// cambia solo la riga "locator" per brano, fornita dal chiamante.
import { sanitizeFilename } from './filename';

export interface M3uTrack {
  artist: string;
  title: string;
  durationS?: number;
}

// Newline in nome playlist/artista/titolo inietterebbero righe nel file
// (bug 22 del report): si appiattiscono a spazio. Per i nomi normali
// l'output è identico a prima.
const flat = (s: string): string => (s ?? '').replace(/[\r\n]+/g, ' ');

/** Contenuto .m3u8 (CRLF). locator(t) = path locale o URL; null = salta. */
export function buildM3u<T extends M3uTrack>(playlistName: string, tracks: T[], locator: (t: T) => string | null): string {
  const lines = ['#EXTM3U', `#PLAYLIST:${flat(playlistName)}`];
  for (const t of tracks) {
    const loc = locator(t);
    if (!loc) continue;
    lines.push(`#EXTINF:${Math.round(t.durationS ?? 0)},${flat(t.artist)} - ${flat(t.title)}`);
    lines.push(loc);
  }
  return lines.join('\r\n');
}

/** Nome file per l'export playlist, con estensione .m3u8. */
export function m3uFileName(playlistName: string): string {
  return `${sanitizeFilename(playlistName, { fallback: 'playlist' })}.m3u8`;
}
