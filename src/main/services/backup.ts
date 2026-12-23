// Backup/restore del profilo utente: gusti imparati, like e playlist.
// Il profilo è il vero valore accumulato — deve sopravvivere a reinstallazioni
// e cambi di PC. Formato: JSON con versione per future migrazioni.
// v2: ogni backup è DI UN profilo — export/import sono scope-ati sull'utente.

import { getDb } from '../db';
import { decayedWeight, tasteProfile } from './library';

interface BackupFile {
  app: 'masterhype';
  version: 1 | 2;
  exportedAt: number;
  user?: { id: number; name: string };
  taste: { kind: string; value: string; weight: number }[];
  // Like su TUTTI i brani — remote_likes e track_likes unite per video_id:
  // il like è sul brano, non sulla riga di libreria (che sul PC di arrivo
  // potrebbe non esistere). All'import torna track_likes se il brano c'è,
  // altrimenti resta remote_likes e addTrack lo converte al download.
  remoteLikes: { videoId: string; title: string; artist: string; thumbnail?: string; durationS?: number; ts: number }[];
  playlists: { name: string; kind: string; tracks: { videoId?: string; title?: string; artist?: string; thumbnail?: string; durationS?: number }[] }[];
}

// Traccia di playlist non presente in libreria al momento dell'import:
// il chiamante la fa scaricare e aggiungere (handlers.addRefToPlaylist).
// position: l'indice originale nella playlist del backup — serve a
// ricostruire l'ORDINE esatto anche se i download finiscono in disordine.
export type MissingTrackFn = (plId: number, t: { videoId: string; title: string; artist: string; thumbnail?: string; durationS?: number }, position?: number) => void;

export function exportBackup(u: number): BackupFile {
  const db = getDb();
  const user = db.prepare('SELECT id, name FROM users WHERE id=?').get(u) as { id: number; name: string } | undefined;
  // Pesi DECADUTI a "ora" (vista tasteProfile): nel file va il gusto reale
  // corrente, non il grezzo ancorato all'ultimo segnale.
  const taste = tasteProfile(u) as BackupFile['taste'];
  const remoteLikes = db.prepare(
    'SELECT video_id as videoId, title, artist, thumbnail, duration_s as durationS, ts FROM remote_likes WHERE user_id=?'
  ).all(u) as BackupFile['remoteLikes'];
  // Like sui brani scaricati: nel file sono like remoti (chiave video_id).
  // La cover locale non è portabile: thumbnail ricavata dal videoId, come fa
  // l'import playlist per i brani mancanti (handlers.importBackupWithDownloads).
  const seenLikes = new Set(remoteLikes.map((l) => l.videoId));
  const likedTracks = db.prepare(
    `SELECT t.video_id as videoId, t.title, t.artist, t.duration_s as durationS, tl.ts
     FROM track_likes tl JOIN tracks t ON t.id = tl.track_id WHERE tl.user_id=?`
  ).all(u) as { videoId: string; title: string; artist: string; durationS: number | null; ts: number }[];
  for (const l of likedTracks) {
    if (seenLikes.has(l.videoId)) continue;
    remoteLikes.push({
      videoId: l.videoId, title: l.title, artist: l.artist,
      thumbnail: /^[\w-]{11}$/.test(l.videoId) ? `https://i.ytimg.com/vi/${l.videoId}/mqdefault.jpg` : undefined,
      durationS: l.durationS ?? undefined, ts: l.ts,
    });
  }
  const playlists = (db.prepare('SELECT id, name, kind FROM playlists WHERE user_id=?').all(u) as { id: number; name: string; kind: string }[])
    .map((p) => ({
      name: p.name, kind: p.kind,
      tracks: (db.prepare(
        `SELECT t.video_id as videoId, t.title, t.artist, t.duration_s as durationS FROM playlist_tracks pt
         JOIN tracks t ON t.id = pt.track_id WHERE pt.playlist_id=? ORDER BY pt.position`
      ).all(p.id) as BackupFile['playlists'][0]['tracks']),
    }));
  return {
    app: 'masterhype', version: 2, exportedAt: Date.now(),
    user: user ? { id: user.id, name: user.name } : undefined,
    taste, remoteLikes, playlists,
  };
}

// Cap import (Fase 1.5): ordini di grandezza sopra l'uso umano, coerenti col
// body remoto da 5MB — un backup oltre questi limiti non è un backup, è un
// vettore per riempire DB/coda download. Rifiuto intero, mai troncamento.
export const BACKUP_CAPS = { taste: 20_000, remoteLikes: 10_000, playlists: 500, tracksPerPlaylist: 5_000, tracksTotal: 10_000 } as const;
const VID_OK = /^[\w:.-]{1,128}$/; // chiave DB: niente slash/controlli; il formato stretto lo impone enqueue
const capStr = (v: unknown, max: number): string | undefined =>
  typeof v === 'string' && v.length <= max ? v : undefined;
const capNum = (v: unknown, min: number, max: number): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : undefined;
const capThumb = (v: unknown): string | undefined =>
  typeof v === 'string' && v.length <= 2048 && v.startsWith('https://') ? v : undefined;

// Merge, non sostituzione: i pesi si sommano (cap ±10), i like si uniscono,
// le playlist vengono create solo se non esiste già una con lo stesso nome.
// Tutto viene importato nel profilo `u` richiedente — anche un backup v1
// (mono-utente) finisce nel profilo corrente.
// Validazione completa PRIMA di scrivere + transazione unica (Fase 1.5):
// un errore a metà non lascia più import parziale non auto-riparabile, e i
// download dei mancanti partono DOPO il commit (side-effect non annullabili).
export function importBackup(raw: unknown, u: number, onMissing?: MissingTrackFn): { taste: number; likes: number; playlists: number } {
  const b = raw as Partial<BackupFile>;
  if (!b || typeof b !== 'object' || b.app !== 'masterhype' || !Array.isArray(b.taste)) {
    throw new Error('File di backup non valido');
  }
  const tasteIn = b.taste;
  const likesIn = Array.isArray(b.remoteLikes) ? b.remoteLikes : [];
  const playlistsIn = Array.isArray(b.playlists) ? b.playlists : [];
  const tracksTotal = playlistsIn.reduce((n, p) => n + (Array.isArray(p?.tracks) ? p.tracks.length : 0), 0);
  if (tasteIn.length > BACKUP_CAPS.taste || likesIn.length > BACKUP_CAPS.remoteLikes
    || playlistsIn.length > BACKUP_CAPS.playlists || tracksTotal > BACKUP_CAPS.tracksTotal
    || playlistsIn.some((p) => Array.isArray(p?.tracks) && p.tracks.length > BACKUP_CAPS.tracksPerPlaylist)) {
    throw new Error('Backup troppo grande: supera i limiti di importazione');
  }
  const db = getDb();
  let nTaste = 0, nLikes = 0, nPl = 0;
  const missing: { plId: number; t: { videoId: string; title: string; artist: string; thumbnail?: string; durationS?: number }; pos: number }[] = [];

  const now = Date.now();
  const backupTs = typeof b.exportedAt === 'number' && Number.isFinite(b.exportedAt) && b.exportedAt > 0
    ? Math.min(b.exportedAt, now) : now;
  const getTaste = db.prepare('SELECT weight, updated_at FROM taste_profile WHERE kind=? AND value=? AND user_id=?');
  const upTaste = db.prepare(
    `INSERT INTO taste_profile (kind, value, weight, updated_at, user_id) VALUES (?,?,?,?,?)
     ON CONFLICT(kind, value, user_id) DO UPDATE SET weight = excluded.weight, updated_at = excluded.updated_at`);
  const findTrack = db.prepare('SELECT id FROM tracks WHERE video_id=? AND deleted_at IS NULL');
  const insTrackLike = db.prepare('INSERT OR IGNORE INTO track_likes (track_id,user_id,ts) VALUES (?,?,?)');
  const insLike = db.prepare(
    `INSERT INTO remote_likes (video_id, title, artist, thumbnail, duration_s, ts, user_id)
     VALUES (?,?,?,?,?,?,?) ON CONFLICT(video_id, user_id) DO NOTHING`);
  const findPl = db.prepare('SELECT id FROM playlists WHERE name=? AND kind=? AND user_id=?');
  const insPl = db.prepare('INSERT INTO playlists (name, kind, created_at, user_id) VALUES (?,?,?,?)');
  const insPt = db.prepare(
    `INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (?,?,?)
     ON CONFLICT(playlist_id, track_id) DO NOTHING`);

  db.exec('BEGIN');
  try {
    for (const t of tasteIn) {
      const kind = capStr(t?.kind, 200);
      const value = capStr(t?.value, 500);
      const weight = capNum(t?.weight, -100, 100);
      if (!kind || !value || weight === undefined) continue;
      const prev = getTaste.get(kind, value, u) as { weight: number; updated_at: number } | undefined;
      const w = (prev ? decayedWeight(prev.weight, prev.updated_at, now) : 0) + decayedWeight(weight, backupTs, now);
      upTaste.run(kind, value, Math.max(-10, Math.min(10, w)), now, u); nTaste++;
    }
    for (const l of likesIn) {
      const videoId = typeof l?.videoId === 'string' && VID_OK.test(l.videoId) ? l.videoId : undefined;
      const title = capStr(l?.title, 500);
      const artist = capStr(l?.artist, 500);
      if (!videoId || !title || !artist) continue;
      const ts = capNum(l.ts, 0, now) ?? now;
      const t = findTrack.get(videoId) as { id: number } | undefined;
      if (t) insTrackLike.run(t.id, u, ts);
      else insLike.run(videoId, title, artist, capThumb(l.thumbnail) ?? null, capNum(l.durationS, 0, 86400) ?? null, ts, u);
      nLikes++;
    }
    for (const p of playlistsIn) {
      const name = capStr(p?.name, 200);
      if (!name || !Array.isArray(p.tracks)) continue;
      const kind = ['cd-audio', 'cd-mp3', 'lista'].includes(p.kind ?? '') ? p.kind! : 'lista';
      const exist = findPl.get(name, kind, u) as { id: number } | undefined;
      if (exist) continue;
      const plId = (insPl.run(name, kind, Date.now(), u).lastInsertRowid as number);
      let pos = 0;
      for (const tr of p.tracks) {
        const myPos = pos++;
        const videoId = typeof tr?.videoId === 'string' && VID_OK.test(tr.videoId) ? tr.videoId : undefined;
        const t = videoId ? findTrack.get(videoId) as { id: number } | undefined : undefined;
        if (t) insPt.run(plId, t.id, myPos);
        else if (onMissing && videoId && !videoId.startsWith('local:')) {
          const title = capStr(tr.title, 500);
          const artist = capStr(tr.artist, 500);
          if (title && artist) {
            missing.push({
              plId, pos: myPos,
              t: { videoId, title, artist, thumbnail: capThumb(tr.thumbnail), durationS: capNum(tr.durationS, 0, 86400) },
            });
          }
        }
      }
      nPl++;
    }
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* niente da annullare */ }
    throw e;
  }
  // Download dei mancanti solo a import committato: un rollback non deve
  // lasciare download accodati per playlist inesistenti.
  if (onMissing) for (const m of missing) { try { onMissing(m.plId, m.t, m.pos); } catch { /* */ } }
  return { taste: nTaste, likes: nLikes, playlists: nPl };
}
