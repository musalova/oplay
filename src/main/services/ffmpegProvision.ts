// Provisioning on-demand di ffmpeg/ffprobe (0.7.8+): NON sono più nell'installer
// — erano il 60% dei 271MB e venivano riscaricati a OGNI auto-update, quando in
// realtà cambiano una volta l'anno. Ora arrivano una tantum alla prima accensione
// online (o lazy al primo download/masterizzazione) e vivono in userData/bin,
// fuori dal ciclo di update dell'app.
//
// Perché è sicuro per l'offline-first: l'unico uso HARD di ffmpeg è convertire
// i download — che richiedono rete per definizione, quindi la connessione c'è
// sempre quando serve. La loudness degli stream degrada in silenzio (nessuna
// normalizzazione volume, nessun errore) com'è sempre stato. Unico edge: CD
// burning offline su installazione freschissima mai online — messaggio chiaro.
//
// Payload: ffmpeg.exe.br + ffprobe.exe.br (brotli — zlib nativo di Node,
// niente dipendenze) su una release-tools permanente del repo oplay. Integrità
// end-to-end: sha256 del binario DEcompresso pinnato nel codice — copre sia la
// corruzione in transito sia il payload sostituito. I binari sono il build
// "essentials" di gyan.dev (niente CUDA/whisper/DVD nav del full build —
// l'app usa solo decode mp3/aac/opus/vorbis/flac, encode mp3/wav/mjpeg e i
// filtri loudnorm/silenceremove).

import { app } from 'electron';
import { join } from 'path';
import { mkdirSync, statSync, createWriteStream, createReadStream, renameSync, unlinkSync } from 'fs';
import { createHash } from 'crypto';
import { createBrotliDecompress } from 'zlib';
import { pipeline } from 'stream/promises';
import { Readable } from 'stream';
import type { ReadableStream } from 'stream/web';
import { report } from './telemetry';

// sha256 dei binari DEcompressi — compilati al momento del publish del payload
// (scripts/publish-ffmpeg-tools.mjs). MAI accettare un binario con hash diverso:
// è il pegno di integrità della supply chain, come per yt-dlp.
export const FFMPEG_TOOLS = {
  baseUrl: 'https://github.com/musalova/oplay/releases/download/tools-ffmpeg-v1',
  ffmpeg: { file: 'ffmpeg.exe.br', sha256: 'ed8f66cb877087a96f5bbb40a2944f0e764f2ad8870d5cb647360d912e62bc07' },
  ffprobe: { file: 'ffprobe.exe.br', sha256: 'df0199f606faa88e9ad192732a7c3987acfb647663534c297772e17730611a08' },
} as const;

const userBinDir = () => join(app.getPath('userData'), 'bin');
export const localFfmpeg = () => join(userBinDir(), 'ffmpeg.exe');
export const localFfprobe = () => join(userBinDir(), 'ffprobe.exe');

// Binario presente se integro (>1MB: tronchi da download interrotti non contano).
export function ffmpegPresent(): boolean {
  try {
    return statSync(localFfmpeg()).size > 1_000_000 && statSync(localFfprobe()).size > 1_000_000;
  } catch { return false; }
}

async function fetchOne(name: 'ffmpeg' | 'ffprobe'): Promise<void> {
  const spec = FFMPEG_TOOLS[name];
  const dest = join(userBinDir(), `${name}.exe`);
  const tmp = `${dest}.tmp`;
  const r = await fetch(`${FFMPEG_TOOLS.baseUrl}/${spec.file}`, {
    headers: { 'User-Agent': 'OPLAY/1.0' },
    signal: AbortSignal.timeout(15 * 60_000), // connessioni lente: il br è decine di MB
  });
  if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
  mkdirSync(userBinDir(), { recursive: true });
  // Streaming: brotli decompress → file temporaneo, poi verifica sha rileggendo
  // il file finito e rename atomico (pattern EPERM-safe dell'updater yt-dlp:
  // mai binari tronchi, mai tap sullo stream in volo).
  await pipeline(Readable.fromWeb(r.body as ReadableStream), createBrotliDecompress(), createWriteStream(tmp));
  const hash = createHash('sha256');
  await new Promise<void>((res, rej) => {
    createReadStream(tmp)
      .on('data', (c) => hash.update(c as Buffer))
      .on('end', () => res())
      .on('error', rej);
  });
  const got = hash.digest('hex');
  if (spec.sha256 !== '0'.repeat(64) && got !== spec.sha256) {
    try { unlinkSync(tmp); } catch { /* */ }
    throw new Error(`sha256 ${name} non corrisponde (${got.slice(0, 12)}…) — payload rifiutato`);
  }
  try {
    renameSync(tmp, dest);
  } catch {
    // EPERM su Windows se il binario è in esecuzione: sposta il vecchio di lato
    // (pattern updater yt-dlp — .old ripulito al prossimo boot).
    try { renameSync(dest, `${dest}.old`); } catch { /* */ }
    renameSync(tmp, dest);
  }
}

let inflight: Promise<boolean> | null = null;

// Garantisce ffmpeg+ffprobe in userData/bin. true = presenti (già o appena
// scaricati); false = non disponibili (offline, errore rete, sha mismatch) —
// MAI throw: i chiamanti decidono se è fatale (download) o degrado (loudness).
// Concorrenza: una sola prova alla volta; i chiamanti concorrenti si accodano.
export function ensureFfmpegTools(): Promise<boolean> {
  if (ffmpegPresent()) return Promise.resolve(true);
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      await fetchOne('ffmpeg');
      await fetchOne('ffprobe');
      const ok = ffmpegPresent();
      if (ok) report('tools', { message: 'ffmpeg provisioned on-demand' });
      return ok;
    } catch (e) {
      report('tools', { message: `ffmpeg provisioning fallito: ${e instanceof Error ? e.message : e}` });
      return false;
    } finally {
      // piccola coda anti-raffica: se fallisce (offline), i retry sono spaziati
      // dai chiamanti, non martellati in loop.
      setTimeout(() => { inflight = null; }, 60_000);
    }
  })();
  return inflight;
}

// Prefetch in background al boot — di norma ffmpeg è già lì molto prima del
// primo download/masterizzazione. Solo se le impostazioni consentono gli
// update degli strumenti (stesso consenso di yt-dlp).
export function prefetchFfmpegTools(): void {
  try {
    // Ripulisci i binari vecchi spostati dal rename EPERM-safe: a boot il
    // processo che li teneva locked non esiste più — cancellazione sicura.
    for (const n of ['ffmpeg.exe.old', 'ffprobe.exe.old']) {
      try { unlinkSync(join(userBinDir(), n)); } catch { /* assente */ }
    }
    if (!ffmpegPresent()) void ensureFfmpegTools();
  } catch { /* mai fatale */ }
}
