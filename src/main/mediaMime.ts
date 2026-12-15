import { extname } from 'node:path';

// Content-Type dei file audio serviti da /media/audio/N. remote.ts imposta
// X-Content-Type-Options: nosniff e iOS Safari rifiuta .m4a/.wav/.aac serviti
// come audio/mpeg — il MIME deve corrispondere al contenitore reale.
export const AUDIO_MIME: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.webm': 'audio/webm',
};

export function audioMimeForPath(fp: string): string {
  return AUDIO_MIME[extname(fp).toLowerCase()] ?? 'audio/mpeg';
}
