import { app } from 'electron';
import { spawn, execFile } from 'child_process';
import { join, dirname } from 'path';
import { mkdirSync, existsSync, writeFileSync, readFileSync, copyFileSync, unlinkSync, readdirSync, statSync, renameSync } from 'fs';
import { randomUUID } from 'crypto';
import { tmpdir } from 'os';
import type { TrackRef, DownloadJob, DownloadStatus } from '../../shared/types';
import { getSettings } from '../settings';
import { IPC, AUDIO_EXTS } from '../../shared/types';
import { addTrack, recordEvent, bumpTaste, findByVideoId, importLocalFile, localVideoId } from './library';
import { artistGenreTags, audiusSearch, audiusStreamUrl } from './sources';
import { ensureFfmpegTools } from './ffmpegProvision';
import { audiusMatch } from '../../shared/ytparse';
import { mapLimit } from './util';
import { report, markBadStream, isBadStream } from './telemetry';
import { searchSongs } from './ytmusic';
import { fetchBestCover } from './coverFetch';
import { getDb } from '../db';
import { writeFileAtomic } from '../fsAtomic';
import { resolveInRenderer } from './rendererResolve';

type NotifyFn = (channel: string, payload: unknown) => void;
let notify: NotifyFn = () => {};

export function setNotifier(fn: NotifyFn): void {
  notify = fn;
}

export function binDir(): string {
  if (app.isPackaged) return join(process.resourcesPath, 'bin');
  // appPath = repo root con `electron .` / electron-vite dev;
  // = <repo>/out/main se lanciato come `electron out/main/index.js`
  const base = app.getAppPath();
  for (const cand of [join(base, 'resources', 'bin'), join(base, '..', '..', 'resources', 'bin')]) {
    if (existsSync(join(cand, 'yt-dlp.exe'))) return cand;
  }
  return join(base, 'resources', 'bin');
}

export function ytDlpPath(): string {
  // Preferisci il binario auto-aggiornato in userData (vedi services/updater.ts);
  // fallback al bundled. Se il file locale è corrotto (<1MB) si ignora.
  const local = join(app.getPath('userData'), 'bin', 'yt-dlp.exe');
  try {
    if (existsSync(local) && statSync(local).size > 1_000_000) return local;
  } catch { /* */ }
  return join(binDir(), process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
}

// Preferisci SEMPRE userData/bin (provisioning on-demand 0.7.8+, vedi
// ffmpegProvision.ts); il bundled resta per le installazioni pre-0.7.8 non
// ancora migrate e il PATH come ultima spiaggia. >1MB: i tronchi da download
// interrotti non contano come binari.
function userBin(name: string): string | null {
  try {
    const local = join(app.getPath('userData'), 'bin', name);
    if (existsSync(local) && statSync(local).size > 1_000_000) return local;
  } catch { /* */ }
  return null;
}

export function ffmpegPath(): string {
  const local = userBin('ffmpeg.exe');
  if (local) return local;
  const bundled = join(binDir(), 'ffmpeg.exe');
  return existsSync(bundled) ? bundled : 'ffmpeg';
}

export function ffprobePath(): string {
  const local = userBin('ffprobe.exe');
  if (local) return local;
  const bundled = join(binDir(), 'ffprobe.exe');
  return existsSync(bundled) ? bundled : 'ffprobe';
}

function sanitize(name: string): string {
  // eslint-disable-next-line no-control-regex -- i caratteri di controllo sono proprio ciò che va tolto dai nomi file
  return name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120);
}

const jobs = new Map<string, DownloadJob>();
const queue: string[] = [];
let active = 0;
const MAX_PARALLEL = 2; // 2 download+conversioni in parallelo: ~dimezza l'attesa su code lunghe
const claimedPaths = new Set<string>(); // evita che 2 job paralleli scelgano lo stesso file di output

// Listener "download finito" (es. playlist che aspettano il brano): ricevono
// il job 'done' con la traccia già registrata in libreria.
const doneListeners = new Set<(job: DownloadJob) => void>();
export function onDownloadDone(fn: (job: DownloadJob) => void): () => void {
  doneListeners.add(fn);
  return () => doneListeners.delete(fn);
}
// Listener "slot liberato" (done O error): serve a ri-accodare le attese
// playlist rimandate per coda piena (Fase 1.5).
const settledListeners = new Set<(job: DownloadJob) => void>();
export function onDownloadSettled(fn: (job: DownloadJob) => void): () => void {
  settledListeners.add(fn);
  return () => settledListeners.delete(fn);
}

// Tetto coda (Fase 1.5): sopra il cap offline del telefono (300) e sopra un
// bulk "scarica tutti" realistico; a 2 paralleli sono già ore di lavoro e
// GB di MP3 potenziali. Senza tetto, enqueue remoti illimitati gonfiavano
// download-queue.json (riscritto a ogni emit) e listJobs.
export const MAX_QUEUE = 500;
export class QueueFullError extends Error {
  constructor() { super(`Coda download piena (${MAX_QUEUE}): riprova quando si libera`); }
}
export function pendingDownloads(): number {
  return [...jobs.values()].filter((j) => !['done', 'error'].includes(j.status)).length;
}

// Coda persistente: i job non finiti sopravvivono a riavvio/aggiornamento
// del PC (prima si perdevano in silenzio — anche quelli chiesti dal
// telefono o arrivati dalla coda offline). Scrittura debounced.
const queueFile = () => join(app.getPath('userData'), 'download-queue.json');
let persistT: ReturnType<typeof setTimeout> | undefined;
function persistQueue(): void {
  clearTimeout(persistT);
  persistT = setTimeout(() => {
    const pending = [...jobs.values()]
      .filter((j) => !['done', 'error'].includes(j.status))
      .map((j) => ({ track: j.track, userId: j.userId ?? 1 }));
    try { writeFileAtomic(queueFile(), JSON.stringify(pending)); } catch { /* disco pieno: la coda resta in memoria */ }
  }, 500);
}
export function restoreQueue(): number {
  try {
    if (!existsSync(queueFile())) return 0;
    const saved = JSON.parse(readFileSync(queueFile(), 'utf-8')) as { track: TrackRef; userId?: number }[];
    let n = 0;
    for (const s of Array.isArray(saved) ? saved : []) {
      // Restore: lavoro già accettato in passato, bypassa il cap coda
      if (s?.track?.videoId) { try { enqueue(s.track, s.userId ?? 1, { bypassCap: true }); n++; } catch { /* track invalida nel file coda */ } }
    }
    return n;
  } catch { return 0; }
}

function emit(job: DownloadJob): void {
  notify(IPC.downloadEvent, { ...job });
  persistQueue();
  if (job.status === 'done') for (const fn of doneListeners) { try { fn({ ...job }); } catch { /* listener non deve rompere la coda */ } }
  if (job.status === 'done' || job.status === 'error') {
    pruneFinished();
    for (const fn of settledListeners) { try { fn({ ...job }); } catch { /* */ } }
  }
}

// L'app vive nel tray per settimane: senza tetto i job finiti restavano in
// memoria per sempre (e listJobs li rispediva tutti a ogni apertura della
// schermata Download, anche al telefono). Si tengono gli ultimi N finiti —
// la Map è in ordine di inserimento, i primi trovati sono i più vecchi.
const MAX_FINISHED = 200;
function pruneFinished(): void {
  let finished = 0;
  for (const j of jobs.values()) if (j.status === 'done' || j.status === 'error') finished++;
  for (const [id, j] of jobs) {
    if (finished <= MAX_FINISHED) break;
    if (j.status === 'done' || j.status === 'error') { jobs.delete(id); finished--; }
  }
}

export function listJobs(): DownloadJob[] {
  // La Map preserva l'ordine di inserimento (cronologico) — il sort per uuid
  // precedente mescolava la lista in ordine casuale
  return [...jobs.values()];
}

export function retryJob(id: string): boolean {
  const j = jobs.get(id);
  if (!j || j.status !== 'error') return false;
  j.status = 'queued';
  j.percent = 0;
  j.error = undefined;
  queue.push(j.id);
  emit(j);
  pump();
  return true;
}

export function dismissJob(id: string): boolean {
  const j = jobs.get(id);
  if (!j || !['done', 'error'].includes(j.status)) return false;
  jobs.delete(id);
  // Tombstone: gli altri dispositivi tolgono il job dalla lista (senza evento
  // la riga restava stale fino al reload).
  emit({ ...j, removed: true });
  return true;
}

export function clearFinished(): number {
  let n = 0;
  for (const [id, j] of jobs) {
    if (['done', 'error'].includes(j.status)) { jobs.delete(id); emit({ ...j, removed: true }); n++; }
  }
  return n;
}

export function enqueue(track: TrackRef, u = 1, opts?: { bypassCap?: boolean }): DownloadJob {
  // Difesa in profondità: videoId fuori formato non entra in URL yt-dlp né
  // in path cover (traversal via ../../ nel nome file copertina).
  if (!/^[A-Za-z0-9_-]{11}$/.test(track?.videoId ?? '') && !/^audius:[\w-]{1,64}$/.test(track?.videoId ?? '')) {
    throw new Error('videoId non valido');
  }
  // Già in coda o in lavorazione: riusa il job esistente
  const active = [...jobs.values()].find(
    (j) => j.track.videoId === track.videoId && !['done', 'error'].includes(j.status));
  if (active) return active;
  // Già in libreria con file presente: completa subito senza riscaricare
  const existing = findByVideoId(track.videoId);
  if (existing && existsSync(existing.filePath)) {
    // Job sintetico "done": niente emit (evita il toast "Scaricato" spurio) e niente riga in Download
    return { id: randomUUID(), track, status: 'done', percent: 100, filePath: existing.filePath };
  }
  if (!opts?.bypassCap && pendingDownloads() >= MAX_QUEUE) throw new QueueFullError();
  const job: DownloadJob = { id: randomUUID(), track, status: 'queued', percent: 0, userId: u };
  jobs.set(job.id, job);
  queue.push(job.id);
  emit(job);
  pump();
  return job;
}

function pump(): void {
  while (queue.length && active < MAX_PARALLEL) {
    const id = queue.shift()!;
    const job = jobs.get(id);
    if (!job) continue;
    active++;
    runJob(job)
      .catch((e) => {
        job.status = 'error';
        job.error = e instanceof Error ? e.message : String(e);
        report('download', { message: job.error, artist: job.track.artist, title: job.track.title, videoId: job.track.videoId });
        emit(job);
      })
      .finally(() => { active--; pump(); });
  }
}

function setStatus(job: DownloadJob, status: DownloadStatus, percent?: number): void {
  if (job.status === status && percent !== undefined && percent === job.percent) return; // evita flood IPC
  job.status = status;
  if (percent !== undefined) job.percent = percent;
  emit(job);
}

async function runJob(job: DownloadJob): Promise<void> {
  const { track } = job;
  const s = getSettings();
  const tmp = join(tmpdir(), 'masterhype');
  mkdirSync(tmp, { recursive: true });

  let rawFile: string | undefined;
  let coverFile: string | undefined;
  let outPath: string | undefined;
  try {
    // 0) ffmpeg è on-demand dal 0.7.8 (fuori dall'installer): di norma già
    //    presente grazie al prefetch di boot — qui è la rete di sicurezza lazy.
    //    Senza ffmpeg niente conversione MP3: meglio un errore chiaro subito
    //    che uno oscuro a metà job. I download richiedono rete per definizione,
    //    quindi il provisioning può sempre avvenire quando serve.
    const ffNow = ffmpegPath();
    if (!(ffNow !== 'ffmpeg' && existsSync(ffNow))) {
      setStatus(job, 'downloading', 0);
      const ok = await ensureFfmpegTools();
      if (!ok) throw new Error('strumenti di conversione non disponibili: serve una connessione una tantum per scaricarli');
    }
    // 1) Download bestaudio via yt-dlp (audio ufficiale, no watermark/voiceover dei video).
    //    Le tracce Audius arrivano dall'endpoint stream (redirect al file): yt-dlp
    //    lo gestisce col generic extractor.
    setStatus(job, 'downloading', 0);
    const srcUrl = track.videoId.startsWith('audius:')
      ? audiusStreamUrl(track.videoId.slice(7))
      : `https://music.youtube.com/watch?v=${track.videoId}`;
    // Percorso felice: risoluzione PoToken nel renderer + download diretto dei
    // byte — la stessa catena della riproduzione (0.7.4), niente gated. La
    // risoluzione avviene ADESSO (esecuzione del job), quindi copre anche la
    // coda persistente e i download chiesti dal telefono; gli URL scadono in
    // ore e non possono essere allegati al job. Qualsiasi fallimento ripiega
    // sulla cascata yt-dlp storica — il download non peggiora mai.
    let directOk = false;
    if (!track.videoId.startsWith('audius:')) {
      const rr = await resolveInRenderer(track.videoId).catch(() => null);
      if (rr?.url) {
        try {
          const ext = (rr.mime ?? '').includes('webm') ? 'webm' : 'm4a';
          const dest = join(tmp, `${job.id}.${ext}`);
          await downloadBytes(rr.url, dest, (p) => setStatus(job, 'downloading', Math.min(58, Math.round(p * 58))));
          directOk = true;
        } catch (e) {
          const sz = existsSync(join(tmp, `${job.id}.${(rr.mime ?? '').includes('webm') ? 'webm' : 'm4a'}`)) ? statSync(join(tmp, `${job.id}.${(rr.mime ?? '').includes('webm') ? 'webm' : 'm4a'}`)).size : 0;
          console.log(`[dl] diretto fallito dopo ${Math.round(sz / 1024)}KB (${e instanceof Error ? e.message : e}), ripiego yt-dlp`);
        }
      }
    }
    if (!directOk) {
      try {
        await runYtDlp(srcUrl, tmp, job.id, (p) => setStatus(job, 'downloading', p));
      } catch {
        // Retry con client alternativo: certi videoId falliscono col client default
        // (inutile per Audius, che non ha extractor-args youtube)
        if (track.videoId.startsWith('audius:')) throw new Error('Download Audius non riuscito');
        await runYtDlp(srcUrl, tmp, job.id, (p) => setStatus(job, 'downloading', p),
          ['--extractor-args', 'youtube:player_client=android']);
      }
    }
    rawFile = findOutput(tmp, job.id);
    if (!rawFile) throw new Error('Download non riuscito: file non trovato');

    // 2) Copertina — escalation hi-res (maxres 1280×720 quando esiste, con
    // validazione dimensionale anti-placeholder): resta embeddata nell'MP3 per
    // sempre, lockscreen/autoradio/CD importerati ereditano la risoluzione.
    if (track.thumbnail) {
      coverFile = join(tmp, `${job.id}.jpg`);
      try {
        const cover = await fetchBestCover(track.thumbnail, track.videoId);
        if (cover) writeFileSync(coverFile, cover.data);
        else coverFile = undefined;
      } catch {
        coverFile = undefined;
      }
    }

    // 3) Conversione: pulizia + loudness + MP3 320 + tag + cover
    setStatus(job, 'converting', 60);
    mkdirSync(s.libraryDir, { recursive: true });
    const base = sanitize(`${track.artist} - ${track.title}`) || job.id;
    const existing = findByVideoId(track.videoId);
    outPath = existing?.filePath ?? join(s.libraryDir, `${base}.mp3`);
    let n = 1;
    // claimedPaths: due job paralleli con lo stesso nome non devono sovrascriversi
    while (!existing && (existsSync(outPath) || claimedPaths.has(outPath)))
      outPath = join(s.libraryDir, `${base} (${++n}).mp3`);
    claimedPaths.add(outPath);

    const filters: string[] = [];
    if (s.trimSilence) {
      // taglia silenzi/intro vuoti tipici dei video — OFF di default: il trim
      // è DISTRUTTIVO (cotto nel file, taglia intro voluti); i gap dei CD
      // audio li gestisce il burning, non il file.
      filters.push('silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.08');
      filters.push('areverse');
      filters.push('silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.08');
      filters.push('areverse');
    }
    // Normalizzazione SENZA distruggere il segnale: si misura l'input_i del
    // sorgente, il guadagno va nei tag ReplayGain/R128 (letti dai player
    // esterni) e nella tabella loudness (l'app lo applica a runtime su
    // <audio>.volume, come già per gli stream). Il loudnorm non si cuoce più
    // nel file: niente doppia compressione psicoacustica, file = originale.
    let lufs: number | null = null;
    if (s.normalizeAudio) lufs = await measureLufs(rawFile);

    const args = ['-y', '-i', rawFile];
    if (coverFile) args.push('-i', coverFile, '-map', '0:a', '-map', '1:v', '-c:v', 'mjpeg', '-disposition:v', 'attached_pic');
    if (filters.length) args.push('-af', filters.join(','));
    args.push(
      '-c:a', 'libmp3lame', '-b:a', `${s.audioQuality}k`,
      '-id3v2_version', '3',
      '-metadata', `title=${track.title}`,
      '-metadata', `artist=${track.artist}`,
    );
    if (track.album) args.push('-metadata', `album=${track.album}`);
    if (lufs != null) {
      storeLoudness(track.videoId, lufs);
      // Tag per i player esterni: replaygain_track_gain = dB per arrivare al
      // riferimento -18 LUFS (89 dB SPL), r128_track_gain = Q7.8 verso -23.
      args.push('-metadata', `replaygain_track_gain=${(-18 - lufs).toFixed(2)} dB`);
      args.push('-metadata', `r128_track_gain=${Math.round((-23 - lufs) * 256)}`);
    }
    // Conversione su file temporaneo + spostamento atomico: scrivere
    // direttamente nel percorso finale lasciava MP3 TRONCHI in libreria a
    // ogni ffmpeg fallito/interrotto (e corrompeva l'eventuale file
    // preesistente sovrascritto con -y). Il temp è nello stesso job.id:
    // la pulizia in finally lo copre se il job muore prima del rename.
    const tmpOut = join(tmp, `${job.id}.out.mp3`);
    args.push(tmpOut);

    await execP(ffmpegPath(), args);
    try {
      renameSync(tmpOut, outPath);
    } catch {
      // volumi diversi (TEMP su C:, libreria su D:): copia e rimuovi
      copyFileSync(tmpOut, outPath);
      try { unlinkSync(tmpOut); } catch { /* in uso: resta nel temp */ }
    }

    // 4) Registra in libreria: durata reale via ffprobe, copertina in userData/covers
    setStatus(job, 'tagging', 95);
    let durationS = track.durationS;
    try {
      const out = await execOut(ffprobePath(), ['-v', 'quiet', '-show_entries', 'format=duration', '-of', 'csv=p=0', outPath]);
      const d = parseFloat(out.trim());
      if (Number.isFinite(d)) durationS = Math.round(d);
    } catch { /* durata dal metadata */ }

    let coverPath: string | undefined;
    if (coverFile && existsSync(coverFile)) {
      const cdir = join(app.getPath('userData'), 'covers');
      mkdirSync(cdir, { recursive: true });
      coverPath = join(cdir, `${track.videoId}.jpg`);
      try { copyFileSync(coverFile, coverPath); } catch { coverPath = undefined; }
    }

    const saved = addTrack({
      videoId: track.videoId, title: track.title, artist: track.artist,
      album: track.album, durationS, filePath: outPath, coverPath,
    });
    recordEvent(saved.id, track.artist, 'download', { title: saved.title, videoId: saved.videoId, thumbnail: saved.thumbnail }, job.userId ?? 1);

    // tag genere per il profilo gusti — cascata completa (iTunes/MusicBrainz
    // inclusi): la chiave Last.fm non è più un collo di bottiglia, in
    // produzione è assente e il genere non nasceva MAI (0/112 misurato).
    const ju = job.userId ?? 1;
    void artistGenreTags(track.artist).then((tags) => {
      if (!tags.length) return;
      getDb().prepare('UPDATE tracks SET genre=? WHERE id=?').run(tags[0], saved.id);
      for (const t of tags.slice(0, 3)) bumpTaste('tag', t, 0.5, ju);
    }).catch(() => {});

    job.filePath = outPath;
    job.percent = 100;
    setStatus(job, 'done', 100);
  } finally {
    if (outPath) claimedPaths.delete(outPath);
    // Pulizia temp: sorgente scaricato e copertina non servono più
    for (const f of [rawFile, coverFile]) {
      if (f && existsSync(f)) try { unlinkSync(f); } catch { /* in uso: resta */ }
    }
    // Anche eventuali .part rimasti da download interrotti
    try {
      for (const f of readdirSync(tmp)) {
        if (f.startsWith(job.id)) try { unlinkSync(join(tmp, f)); } catch { /* ignora */ }
      }
    } catch { /* ignora */ }
  }
}

// Download diretto dei byte da URL googlevideo risolto in renderer (PoToken).
// Sostituisce yt-dlp sul percorso felice: niente extractor da aggiornare,
// niente EJS warning, niente gated — la stessa catena che riproduce.
// Stall watchdog per-chunk: googlevideo a volte impunta a metà stream —
// 45s di silenzio = morto, si butta e il chiamante ripiega su yt-dlp.
// Download diretto dei byte da URL googlevideo risolto in renderer (PoToken).
// Sostituisce yt-dlp sul percorso felice: niente extractor da aggiornare,
// niente EJS warning, niente gated — la stessa catena che riproduce.
// Chunk da 1MB in parallelo (4 connessioni): YouTube strozza la velocità di
// OGNI connessione a poco più del bitrate di playback (~90s per brano
// misurato) — i range paralleli moltiplicano il throughput e isolano le
// micro-disconnessioni ("terminated" a stream lungo osservato in audit):
// il chunk morto si ritenta, non il file intero. Senza Accept-Ranges si
// ripiega sullo stream singolo.
async function downloadBytes(url: string, dest: string, onPct: (p: number) => void): Promise<void> {
  const { openSync, writeSync, closeSync, ftruncateSync } = await import('fs');
  // Sonda: primo byte per leggere content-range (dimensione + supporto range).
  const probe = await fetch(url, { headers: { Range: 'bytes=0-0' }, signal: AbortSignal.timeout(20_000) });
  if (!probe.ok && probe.status !== 206) throw new Error(`sonda HTTP ${probe.status}`);
  const cr = probe.headers.get('content-range') ?? '';
  const total = Number(cr.match(/\/(\d+)$/)?.[1] ?? 0) || Number(probe.headers.get('content-length') ?? 0);
  try { await probe.body?.cancel(); } catch { /* */ }
  if (!total || probe.status !== 206) {
    // Niente range: stream singolo — lento ma funzionale.
    await downloadStream(url, dest, onPct);
    return;
  }
  const CHUNK = 1024 * 1024;
  const chunks: [number, number][] = [];
  for (let off = 0; off < total; off += CHUNK) chunks.push([off, Math.min(off + CHUNK, total) - 1]);
  const fd = openSync(dest, 'w');
  let done = 0;
  const gotByChunk = new Map<number, number>();
  try {
    const worker = async (): Promise<void> => {
      for (;;) {
        const c = chunks.shift();
        if (!c) return;
        const [a, b] = c;
        let ok = false;
        for (let attempt = 0; attempt < 3 && !ok; attempt++) {
          try {
            const r = await fetch(url, { headers: { Range: `bytes=${a}-${b}` }, signal: AbortSignal.timeout(90_000) });
            if (r.status !== 206 || !r.body) throw new Error(`chunk HTTP ${r.status}`);
            const buf = Buffer.from(await r.arrayBuffer());
            const want = b - a + 1;
            if (buf.byteLength < want) throw new Error(`chunk corto ${buf.byteLength}/${want}`);
            writeSync(fd, buf, 0, want, a);
            gotByChunk.set(a, want);
            done++;
            onPct(done / Math.ceil(total / CHUNK));
            ok = true;
          } catch { if (attempt === 2) throw new Error(`chunk @${a} fallito 3 volte`); }
        }
      }
    };
    await Promise.all(Array.from({ length: 4 }, () => worker()));
    ftruncateSync(fd, total);
  } finally {
    try { closeSync(fd); } catch { /* */ }
  }
  const sz = statSync(dest).size;
  if (sz < total) throw new Error(`download troncato: ${sz}/${total} byte`);
}

// Stream singolo con watchdog di stallo — fallback per URL senza range.
async function downloadStream(url: string, dest: string, onPct: (p: number) => void): Promise<void> {
  const ctrl = new AbortController();
  let stall = setTimeout(() => ctrl.abort(), 45_000);
  const hardCap = setTimeout(() => ctrl.abort(), 15 * 60_000);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const total = Number(res.headers.get('content-length') ?? 0);
    const { createWriteStream } = await import('fs');
    const out = createWriteStream(dest);
    try {
      const reader = res.body.getReader();
      let got = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        clearTimeout(stall);
        stall = setTimeout(() => ctrl.abort(), 45_000);
        got += value.byteLength;
        if (!out.write(Buffer.from(value))) await new Promise<void>((r) => out.once('drain', () => r()));
        if (total > 0) onPct(got / total);
      }
    } finally {
      await new Promise<void>((r) => out.end(() => r()));
    }
    if (total > 0) {
      const sz = statSync(dest).size;
      if (sz < total * 0.97) throw new Error(`download troncato: ${sz}/${total} byte`);
    }
  } finally {
    clearTimeout(stall);
    clearTimeout(hardCap);
  }
}

function findOutput(dir: string, id: string): string | undefined {
  // .out.mp3 escluso: è l'output temporaneo della conversione, non il
  // download — sopravvive ai crash e verrebbe scambiato per il sorgente
  // (ffmpeg leggerebbe e scriverebbe LO STESSO file: input troncato).
  const f = readdirSync(dir).find((x) => x.startsWith(id) && !x.endsWith('.jpg') && !x.endsWith('.part') && !x.endsWith('.out.mp3'));
  return f ? join(dir, f) : undefined;
}

function runYtDlp(url: string, dir: string, id: string, onPct: (p: number) => void, extra: string[] = []): Promise<void> {
  return new Promise((resolve, reject) => {
    const ffDir = dirname(ffmpegPath());
    const args = ['-f', 'bestaudio/best', '--no-playlist', '--newline', '--progress', ...extra];
    if (ffDir !== '.') args.push('--ffmpeg-location', ffDir);
    args.push('-o', join(dir, `${id}.%(ext)s`), url);
    const proc = spawn(ytDlpPath(), args, { windowsHide: true });
    // Timeout di STALLO, non assoluto: yt-dlp stampa progress in continuazione
    // mentre scarica — 3 minuti di silenzio totale = impuntato (socket appeso),
    // mentre un download lento ma vivo non viene più ucciso per colpa del
    // tetto fisso (mixtape lunghi su connessioni lente superavano i 15 min).
    let lastOut = Date.now();
    const watchdog = setInterval(() => {
      if (Date.now() - lastOut > 3 * 60_000) { try { proc.kill(); } catch { /* */ } }
    }, 15_000);
    const killer = setTimeout(() => { try { proc.kill(); } catch { /* */ } }, 30 * 60_000); // tetto di sicurezza estremo
    // stderr cresce per tutto il download (progress + warning): su un file da
    // 15 min accumulava MB inutili. Teniamo la coda — cleanErr cerca gli ERROR.
    let err = '';
    proc.stderr.on('data', (d) => { lastOut = Date.now(); err = (err + String(d)).slice(-20_000); });
    proc.stdout.on('data', (d) => {
      lastOut = Date.now();
      const m = /\[download\]\s+([\d.]+)%/.exec(String(d));
      if (m) onPct(Math.min(58, Math.round(parseFloat(m[1]) * 0.58)));
    });
    proc.on('close', (code) => {
      clearTimeout(killer);
      clearInterval(watchdog);
      if (code === 0) resolve();
      else reject(new Error(`yt-dlp exit ${code}: ${cleanErr(err).slice(0, 300)}`));
    });
    proc.on('error', (e) => { clearTimeout(killer); clearInterval(watchdog); reject(new Error(`yt-dlp non avviato: ${e.message}`)); });
  });
}

function execOut(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true }, (e, so) => (e ? reject(e) : resolve(so)));
  });
}

function execP(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, timeout: 300_000 }, (e, _so, se) => {
      if (e) reject(new Error(`${cmd}: ${se?.slice(-400) || e.message}`));
      else resolve();
    });
  });
}

// ---- Import file locali (drag&drop) ----
// Lista condivisa con safeUploadName: un file accettato all'upload dal
// telefono (es. .webm) entra in libreria invece di tornare 0 in silenzio.
const AUDIO_EXT = new Set<string>(AUDIO_EXTS);

async function probeAudio(p: string): Promise<{ durationS?: number; title?: string; artist?: string; album?: string }> {
  try {
    const out = await execOut(ffprobePath(), [
      '-v', 'quiet', '-show_entries', 'format=duration:format_tags=title,artist,album', '-of', 'json', p,
    ]);
    const j = JSON.parse(out);
    const tags = j.format?.tags ?? {};
    const pick = (k: string) => tags[k] ?? tags[k.toUpperCase()] ?? tags[k.charAt(0).toUpperCase() + k.slice(1)];
    const d = parseFloat(j.format?.duration);
    return {
      durationS: Number.isFinite(d) ? Math.round(d) : undefined,
      title: pick('title'), artist: pick('artist'), album: pick('album'),
    };
  } catch {
    return {};
  }
}

// Copia di un download nato sul TELEFONO che risale al PC (POST /api/upload
// con ?vid=): il file entra in libreria con la stessa pipeline dell'import
// (copia + ffprobe) ma poi l'identità viene riscritta sul videoId YouTube
// REALE — non un 'local:' anonimo. È il ponte che rende masterizzabile la
// musica raccolta dal telefono: dedup per videoId, stream fallback, overlay
// della riga phoneOnly e like remoti si allineano da soli.
// Nessun evento 'download': il segnale di gusto lo ha già prodotto il
// telefono quando l'utente ha scaricato — questo è un passaggio meccanico.
export async function importPhoneCopy(
  srcPath: string,
  meta: { videoId: string; title?: string; artist?: string; durationS?: number },
): Promise<{ id: number; created: boolean } | null> {
  if (!/^[A-Za-z0-9_-]{11}$/.test(meta.videoId ?? '')) return null;
  // Già in libreria col vero videoId (scaricato sul PC nel frattempo, o
  // upload ripetuto): la copia è ridondante — si risponde l'id esistente.
  const existing = findByVideoId(meta.videoId);
  if (existing && existsSync(existing.filePath)) return { id: existing.id, created: false };
  const probe = await probeAudio(srcPath);
  const t = importLocalFile(srcPath, getSettings().libraryDir, () => probe);
  if (!t) return null;
  // Importa prima come 'local:' poi riscrive: se la UNIQUE su video_id
  // esplode (download PC concorrente sullo stesso video) la copia nuova è un
  // doppione — via la riga e il file appena creati, resta l'originale.
  try {
    getDb().prepare('UPDATE tracks SET video_id=?, title=?, artist=?, duration_s=COALESCE(?, duration_s) WHERE id=?')
      .run(meta.videoId, meta.title || t.title, meta.artist || t.artist, meta.durationS ?? null, t.id);
  } catch {
    try { getDb().prepare('DELETE FROM tracks WHERE id=?').run(t.id); } catch { /* */ }
    try { if (t.filePath !== srcPath) unlinkSync(t.filePath); } catch { /* */ }
    const real = findByVideoId(meta.videoId);
    return real ? { id: real.id, created: false } : null;
  }
  // I like remoti sul videoId diventano like locali — la riscrittura dell'id
  // è avvenuta DOPO addTrack, quindi la conversione va rifatta qui a mano.
  const db = getDb();
  const likers = db.prepare('SELECT user_id FROM remote_likes WHERE video_id=?').all(meta.videoId) as { user_id: number }[];
  for (const l of likers)
    db.prepare('INSERT OR IGNORE INTO track_likes (track_id,user_id,ts) VALUES (?,?,?)').run(t.id, l.user_id, Date.now());
  if (likers.length) db.prepare('DELETE FROM remote_likes WHERE video_id=?').run(meta.videoId);
  return { id: t.id, created: true };
}

// Async + 3 probe in parallelo: non blocca il main process su drop di molti file
export async function importFiles(paths: string[], u = 1): Promise<number> {
  let n = 0;
  const lib = getSettings().libraryDir;
  await mapLimit(paths, 3, async (p) => {
    const ext = p.slice(p.lastIndexOf('.')).toLowerCase();
    if (!AUDIO_EXT.has(ext)) return;
    // Già in libreria: conta come importato (l'utente lo ritrova) ma niente
    // ffprobe, niente copia e niente evento 'download' ripetuto — ogni
    // re-drop gonfiava il peso dell'artista nei gusti.
    const known = findByVideoId(localVideoId(p));
    if (known && existsSync(known.filePath)) { n++; return; }
    const meta = await probeAudio(p);
    const t = importLocalFile(p, lib, () => meta);
    if (t) { recordEvent(t.id, t.artist, 'download', { title: t.title, videoId: t.videoId, thumbnail: t.thumbnail }, u); n++; }
  });
  return n;
}

// ---- Anteprima stream ----
const urlCache = new Map<string, { url: string; exp: number }>();
const videoCache = new Map<string, { url: string; exp: number }>();
// Le cache URL non devono crescere all'infinito in sessioni lunghe
function cacheSet(m: Map<string, { url: string; exp: number }>, k: string, v: { url: string; exp: number }): void {
  if (m.size >= 500) m.delete(m.keys().next().value!); // eviction FIFO
  m.set(k, v);
}

// Alcune tracce rispondono solo con certi client/formati (age-gate, formati
// EJS mancanti, throttling): scaletta di tentativi prima di arrendersi.
// MISURATO in produzione (dicembre 2026): YouTube gatea sistematicamente i
// formati di qualità senza PoToken — itag 140/251/webm/18 TUTTI 403 a offset
// >0 su ogni video testato, e i client android/ios/tv non risolvono nemmeno
// più. Unico formato servibile: itag 139 (m4a ~48kbps). L'ultimo tentativo
// degrada la qualità invece di arrendersi al silenzio: la musica non si ferma
// e la telemetria conta quanto spesso succede (stream-degraded).
const STREAM_TRIES: string[][] = [
  ['-f', 'bestaudio/best'],
  ['-f', 'bestaudio/best', '--extractor-args', 'youtube:player_client=android'],
  ['-f', 'bestaudio/best', '--extractor-args', 'youtube:player_client=tv_embedded'],
  ['-f', '139/worstaudio[ext=m4a]/worstaudio'],
];
// Indice in STREAM_TRIES da cui la qualità è degradata (bitrate minimo ma servibile)
const DEGRADED_FROM = 3;

// stderr di yt-dlp è rumoroso (warning EJS, deprecation): tieni solo gli ERROR
const cleanErr = (se?: string) =>
  (se ?? '').split('\n').filter((l) => /error|fail|unavailable|forbidden/i.test(l)).join(' ').slice(0, 200)
  || se?.slice(-200) || '';

function probeStream(videoId: string, args: string[], host = 'music.youtube.com', timeoutMs = 30_000): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    execFile(ytDlpPath(), [...args, '-g', `https://${host}/watch?v=${videoId}`],
      { windowsHide: true, timeout: timeoutMs }, (e, so, se) => {
        const u = so.trim().split('\n')[0];
        if (e || !u.startsWith('http')) reject(new Error(cleanErr(se) || 'stream url non disponibile'));
        else resolve(u);
      });
  });
}

// Budget residuo per una risoluzione con deadline: il client remoto timeouta
// la chiamata playStream a 30s — lavorare oltre significherebbe bruciare
// yt-dlp/heal su una risposta che il telefono non aspetta più.
const budgetLeft = (deadline?: number): number => (deadline == null ? 30_000 : Math.max(1_000, deadline - Date.now()));

export async function streamUrl(videoId: string, deadline?: number): Promise<string> {
  const hit = urlCache.get(videoId);
  if (hit && hit.exp > Date.now()) return hit.url;
  // Tracce Audius: l'endpoint /stream risponde 302 verso il file audio —
  // verifichiamo che esista davvero e restituiamo l'endpoint (il player
  // e ffmpeg seguono il redirect da soli).
  if (videoId.startsWith('audius:')) {
    const u = audiusStreamUrl(videoId.slice(7));
    const res = await fetch(u, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(Math.min(10_000, budgetLeft(deadline))) });
    if (![200, 301, 302, 303, 307, 308].includes(res.status))
      throw new Error(`audius stream ${res.status}`);
    cacheSet(urlCache, videoId, { url: u, exp: Date.now() + 5 * 3600_000 });
    return u;
  }
  let lastErr = 'stream url non disponibile';
  for (let ti = 0; ti < STREAM_TRIES.length; ti++) {
    const args = STREAM_TRIES[ti];
    const left = deadline == null ? 30_000 : deadline - Date.now();
    if (left <= 0) { lastErr = 'risoluzione stream fuori tempo'; break; }
    try {
      const url = await probeStream(videoId, args, 'music.youtube.com', Math.min(30_000, left));
      // Validazione PRIMA del caching: il probe (ultimo byte) costa solo alla
      // risoluzione — i cache-hit non lo ripagano più a ogni play. Un URL
      // gated non entra in cache: si prova il prossimo client della cascata.
      // Il caso "URL marcisce nel corso della cache" (es. cambio IP WAN del
      // PC) resta coperto dal path di errore in play: noteStreamDead + heal.
      if (!(await validateStreamUrl(url))) {
        lastErr = 'URL stream non servibile (probe ultimo byte fallita)';
        continue;
      }
      if (ti >= DEGRADED_FROM) {
        // Qualità degradata accettata: TTL breve — se il gating si allenta
        // (o yt-dlp impara il PoToken) il prossimo giro ritenta la qualità.
        report('stream-degraded', { videoId, message: 'qualità ridotta: formati migliori gated' });
        cacheSet(urlCache, videoId, { url, exp: Date.now() + 3600_000 });
      } else {
        cacheSet(urlCache, videoId, { url, exp: Date.now() + 5 * 3600_000 });
      }
      return url;
    } catch (e) { lastErr = e instanceof Error ? e.message : String(e); }
  }
  throw new Error(lastErr);
}

// Un URL googlevideo risolto non è detto che suoni: il "gating" (sps=2)
// serve solo il primo ~1MB, ogni range a offset>0 dà 403 — l'<audio> muore
// a metà brano e il telefono saltava traccia dopo traccia. Stessa disciplina
// della cascata del telefono (probeStreamUrl in direct.ts): probe sull'
// ULTIMO byte — se risponde, l'intero file è servibile.
const STREAM_VALIDATE_TIMEOUT = 6_000;
async function validateStreamUrl(u: string): Promise<boolean> {
  const probe = (range: string) =>
    fetch(u, { headers: { Range: range }, signal: AbortSignal.timeout(STREAM_VALIDATE_TIMEOUT) });
  try {
    let clen = Number(new URL(u).searchParams.get('clen'));
    if (!(clen > 2)) {
      const h = await probe('bytes=0-0');
      await h.arrayBuffer().catch(() => {});
      if (h.status !== 206) return false;
      const m = /\/(\d+)\s*$/.exec(h.headers.get('content-range') ?? '');
      clen = m ? +m[1] : 0;
      if (!(clen > 2)) return false;
    }
    const r = await probe(`bytes=${clen - 1}-${clen - 1}`);
    await r.arrayBuffer().catch(() => {});
    return r.status === 206 || r.status === 200;
  } catch { return false; }
}

// Stream video SOLO VIDEO ≤720p per la vista Now Playing — gira muto
// (l'audio resta al <audio> di PlayerBar), quindi i formati video-only DASH
// vanno benissimo e non serve un file muxed.
export async function videoUrl(videoId: string, maxH = 720): Promise<string> {
  if (videoId.startsWith('audius:')) throw new Error('Audius non ha video'); // niente report: non è un errore
  // Qualità: 720 (default, leggero) o 1080 (HD, vista a tutto schermo)
  const h = maxH >= 1080 ? 1080 : 720;
  const ck = `${videoId}@${h}`;
  const hit = videoCache.get(ck);
  if (hit && hit.exp > Date.now()) return hit.url;
  let lastErr = 'video non disponibile';
  for (const fmt of [`bestvideo[height<=${h}][ext=mp4]/bestvideo[height<=${h}]/best[vcodec!=none]`, 'bestvideo/best[vcodec!=none]']) {
    try {
      const url = await probeStream(videoId, ['-f', fmt], 'www.youtube.com');
      cacheSet(videoCache, ck, { url, exp: Date.now() + 5 * 3600_000 });
      return url;
    } catch (e) { lastErr = e instanceof Error ? e.message : String(e); }
  }
  report('video', { videoId, message: lastErr });
  throw new Error(lastErr);
}

// ---- Auto-riparazione degli stream ----
// Un videoId può fallire per vari motivi: video rimosso/privato, blocco
// regionale, age-gate, rate-limit di yt-dlp. Invece di arrendersi:
// 1) si marca il videoId come difettoso (non verrà più riprovato né
//    riproposto in ricerca);
// 2) si cerca lo stesso brano con "artista titolo" e si provano le
//    alternative fino a trovare uno stream che risponde;
// 3) tutto viene registrato in telemetria — la diagnostica mostra dove
//    concentrare gli sforzi.

const HEAL_CANDIDATES = 4;

// Risolve + valida un videoId (streamUrl seguito dalla probe ultimo-byte).
// Il resolver vive in playStream e condivide il deadline con healStream:
// il client remoto timeouta la chiamata a 30s — oltre il budget il lavoro
// su yt-dlp/search/Audius diventava orfano mentre il telefono saltava il brano.
type StreamResolver = (vid: string, art?: string, tit?: string) => Promise<string>;

async function healStream(videoId: string, artist: string, title: string, cause: string | undefined,
  resolve: StreamResolver, deadline: number): Promise<{ url: string; videoId: string }> {
  // Pertinenza obbligatoria anche sui candidati YouTube (non solo Audius):
  // gli stream sani (PoToken) ora superano la probe — senza il filtro un brano
  // morto verrebbe "riparato" col primo video a caso della ricerca, e l'utente
  // sentirebbe musica che non ha scelto. Meglio fallire che il brano sbagliato.
  const alts = (await searchSongs(`${artist} ${title}`.trim()).catch(() => []))
    .filter((t) => t.videoId !== videoId && !isBadStream(t.videoId) && audiusMatch(t.artist, t.title, artist, title))
    .slice(0, HEAL_CANDIDATES);
  for (const alt of alts) {
    if (Date.now() >= deadline) break;
    try {
      const url = await resolve(alt.videoId, alt.artist, alt.title);
      report('play', { artist, title, videoId: alt.videoId, healed: true,
        message: `riparato: ${videoId} → ${alt.videoId}${cause ? ` (${cause})` : ''}` });
      return { url, videoId: alt.videoId };
    } catch { markBadStream(alt.videoId, alt.artist, alt.title); }
  }
  // Ultima spiaggia: Audius (catalogo alternativo legale). Solo con match
  // stretto artista+titolo — meglio fallire che suonare il brano sbagliato.
  for (const m of await audiusSearch(`${artist} ${title}`).catch(() => [])) {
    if (!audiusMatch(m.artist, m.title, artist, title)) continue;
    if (Date.now() >= deadline) break;
    try {
      const url = await resolve(`audius:${m.id}`, artist, title); // valida che lo stream esista
      report('play', { artist, title, videoId: `audius:${m.id}`, healed: true,
        message: `riparato via Audius: ${videoId} → ${m.id}${cause ? ` (${cause})` : ''}` });
      return { url, videoId: `audius:${m.id}` };
    } catch { markBadStream(`audius:${m.id}`, artist, title); }
  }
  throw new Error(cause || 'stream non risolvibile');
}

// Risolve l'URL audio per un brano, auto-riparandolo se lo stream è difettoso.
const PLAY_RESOLVE_BUDGET = 25_000; // < timeout client (30s): mai lavoro orfano
export async function playStream(videoId: string, artist: string, title: string): Promise<{ url: string; videoId: string; healed: boolean }> {
  const deadline = Date.now() + PLAY_RESOLVE_BUDGET;
  const done = (url: string, vid: string, healed: boolean) => {
    analyzeLoudness(vid, url); // in background: misura per la normalizzazione volume
    return { url, videoId: vid, healed };
  };
  // streamUrl risolve E valida prima di cachare: un URL che arriva da qui
  // è già dimostrato servibile — la doppia validazione a ogni play (1-4s
  // persi per brano anche a cache calda) è rimossa per progetto.
  const resolve: StreamResolver = async (vid, _art, _tit) => {
    if (Date.now() >= deadline) throw new Error('risoluzione stream fuori tempo');
    return streamUrl(vid, deadline);
  };
  const heal = (cause?: string) => healStream(videoId, artist, title, cause, resolve, deadline);
  if (isBadStream(videoId)) {
    const h = await heal('stream già noto difettoso');
    return done(h.url, h.videoId, true);
  }
  try {
    return done(await resolve(videoId), videoId, false);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    markBadStream(videoId, artist, title);
    report('play', { message: msg, artist, title, videoId });
    const h = await heal(msg);
    return done(h.url, h.videoId, true);
  }
}

// Segnalato dal renderer quando un URL risolto muore in fase di play (403 ecc.)
// detail porta il perché (codice media error + secondi suonati): i burst
// episodici in produzione erano invisibili alla diagnosi — "cosa" è morto
// si sapeva, "come" no.
export function noteStreamDead(videoId: string, artist?: string, title?: string, detail?: string, ts?: number): void {
  urlCache.delete(videoId);
  markBadStream(videoId, artist, title);
  report('stream-dead', { artist, title, videoId, message: `URL risolto ma errore in riproduzione${detail ? ` — ${detail}` : ''}` }, ts);
}

// ---- Normalizzazione volume in anteprima ----
// NIENTE loudnorm cotto nel file: il download conserva il segnale com'è e la
// misura input_i (LUFS integrato) va nella tabella loudness + nei tag
// ReplayGain/R128 — il renderer applica il guadagno a runtime via
// <audio>.volume. La misura è persistente: una traccia si misura una volta sola.

const lufsMem = new Map<string, number>();
const lufsInflight = new Set<string>();

export function loudnessOf(videoId: string): number | null {
  const m = lufsMem.get(videoId);
  if (m !== undefined) return m;
  try {
    const r = getDb().prepare('SELECT lufs FROM loudness WHERE video_id=?').get(videoId) as { lufs: number } | undefined;
    if (r) { lufsMem.set(videoId, r.lufs); return r.lufs; }
  } catch { /* tabella non ancora pronta */ }
  return null;
}

function storeLoudness(videoId: string, lufs: number): void {
  lufsMem.set(videoId, lufs);
  try {
    getDb().prepare('INSERT OR REPLACE INTO loudness (video_id,lufs,ts) VALUES (?,?,?)')
      .run(videoId, lufs, Date.now());
  } catch { /* ignora */ }
}

// Misura input_i (LUFS integrato) di un file/URL via ffmpeg loudnorm in
// sola analisi. null se la misura non è utile (errore, silenzio, timeout).
function measureLufs(input: string, sampleS = 0): Promise<number | null> {
  return new Promise((resolve) => {
    const args = ['-nostats', '-i', input];
    // 60s di campione bastano per una stima decente dell'integrato (stream)
    if (sampleS > 0) args.push('-t', String(sampleS));
    args.push('-af', 'loudnorm=print_format=json', '-f', 'null', '-');
    const proc = spawn(ffmpegPath(), args, { windowsHide: true });
    let se = '';
    proc.stderr.on('data', (d) => { se += String(d); if (se.length > 200_000) se = se.slice(-100_000); });
    const kill = setTimeout(() => { try { proc.kill(); } catch { /* */ } }, 90_000);
    const done = () => {
      clearTimeout(kill);
      const m = /"input_i"\s*:\s*"(-?[\d.]+)"/.exec(se);
      const lufs = m ? parseFloat(m[1]) : NaN;
      resolve(Number.isFinite(lufs) && lufs > -70 ? lufs : null); // -inf/silenzio: non utile
    };
    proc.on('error', () => { clearTimeout(kill); resolve(null); });
    proc.on('close', done);
  });
}

function analyzeLoudness(videoId: string, url: string): void {
  if (lufsInflight.has(videoId) || loudnessOf(videoId) != null) return;
  lufsInflight.add(videoId);
  void measureLufs(url, 60)
    .then((lufs) => { if (lufs != null) storeLoudness(videoId, lufs); })
    .finally(() => lufsInflight.delete(videoId));
}
