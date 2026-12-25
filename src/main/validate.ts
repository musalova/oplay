// Validazione runtime ai confini IPC/HTTP (Fase 1.2). I tipi TypeScript sono
// solo compile-time: da remoto arriva JSON arbitrario e un valore avvelenato
// nelle settings o un TrackRef ostile restavano persistiti a rompere boot,
// ffmpeg o fetch. Qui si filtra/rifiuta PRIMA degli handler, con regole
// leggere e compatibili: le settings invalide si scartano chiave per chiave
// (la UI salva oggetti interi), gli argomenti strutturalmente sbagliati sui
// canali esposti si rifiutano con errore esplicito.
import { IPC, type Settings, type TrackRef } from '../shared/types';

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max: number): string | undefined =>
  typeof v === 'string' && v.length <= max ? v : undefined;
const num = (v: unknown, min: number, max: number): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : undefined;
const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);

// videoId YouTube: 11 caratteri [A-Za-z0-9_-]. I videoId locali ('local:…')
// esistono per import/telefono: ammessi solo dove il canale li gestisce.
export const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
export const isVideoId = (v: unknown): v is string => typeof v === 'string' && VIDEO_ID_RE.test(v);
const isLocalId = (v: unknown): v is string =>
  typeof v === 'string' && /^local:[A-Za-z0-9._-]{1,120}$/.test(v);
export const isAudiusId = (v: unknown): v is string =>
  typeof v === 'string' && /^audius:[\w-]{1,64}$/.test(v);

// ---- Settings: schema leggero tipi/range per chiave nota ----
// Ritorna SOLO le chiavi valide: una chiave avvelenata non si persiste e non
// blocca il salvataggio delle altre (compatibilità UI che manda tutto).
export function validateSettingsPatch(patch: unknown): Partial<Settings> {
  if (!isObj(patch)) return {};
  const out: Record<string, unknown> = {};
  const put = (k: string, v: unknown) => { if (v !== undefined) out[k] = v; };
  put('libraryDir', str(patch.libraryDir, 1024));
  if (patch.audioQuality === '320' || patch.audioQuality === '256' || patch.audioQuality === '192') {
    out.audioQuality = patch.audioQuality;
  }
  put('normalizeAudio', bool(patch.normalizeAudio));
  put('trimSilence', bool(patch.trimSilence));
  put('burnSpeed', num(patch.burnSpeed, 0, 64));
  if (typeof patch.country === 'string' && /^[A-Za-z]{2}$/.test(patch.country)) {
    out.country = patch.country.toUpperCase();
  }
  put('lastfmApiKey', str(patch.lastfmApiKey, 256));
  put('spotifyClientId', str(patch.spotifyClientId, 256));
  put('spotifyClientSecret', str(patch.spotifyClientSecret, 512));
  put('spotifyConnected', bool(patch.spotifyConnected));
  put('spotifyRefreshToken', str(patch.spotifyRefreshToken, 4096));
  put('autoUpdateTools', bool(patch.autoUpdateTools));
  put('remoteEnabled', bool(patch.remoteEnabled));
  put('remoteToken', str(patch.remoteToken, 256));
  const port = num(patch.remotePort, 1024, 65535);
  if (port !== undefined && Number.isInteger(port)) out.remotePort = port;
  put('keepAwake', bool(patch.keepAwake));
  put('autostart', bool(patch.autostart));
  const cu = num(patch.currentUser, 1, 1_000_000);
  if (cu !== undefined && Number.isInteger(cu)) out.currentUser = cu;
  // updateUrl: vuoto (feed default) o https; http solo loopback (stessa
  // regola del feed: un EXE scaricato da http LAN è sostituibile in rete).
  if (typeof patch.updateUrl === 'string' && patch.updateUrl.length <= 2048) {
    const u = patch.updateUrl.trim();
    if (!u) out.updateUrl = '';
    else {
      try {
        const url = new URL(u);
        const loop = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '::1';
        if (url.protocol === 'https:' || (url.protocol === 'http:' && loop)) out.updateUrl = u;
      } catch { /* URL invalida: scartata */ }
    }
  }
  put('autoUpdateApp', bool(patch.autoUpdateApp));
  put('startupShowcase', bool(patch.startupShowcase));
  return out as Partial<Settings>;
}

// ---- TrackRef: forma minima sicura per enqueue/addRef/likeRemote ----
// filePath del client NON passa mai (path arbitrari del PC); thumbnail solo
// https (la fetch copertine ha comunque la sua allowlist host, coverFetch).
export function sanitizeTrackRef(v: unknown): TrackRef | null {
  if (!isObj(v)) return null;
  const videoId = isVideoId(v.videoId) || isLocalId(v.videoId) || isAudiusId(v.videoId) ? v.videoId : null;
  if (!videoId) return null;
  const title = str(v.title, 500);
  const artist = str(v.artist, 500);
  if (title === undefined || artist === undefined) return null;
  const out: TrackRef = {
    videoId,
    title,
    artist,
    source: v.source === 'youtube' || v.source === 'library' ? v.source : 'ytmusic',
  };
  const id = num(v.id, 1, Number.MAX_SAFE_INTEGER);
  if (id !== undefined && Number.isInteger(id)) out.id = id;
  const album = str(v.album, 500);
  if (album !== undefined) out.album = album;
  const dur = num(v.durationS, 0, 24 * 3600);
  if (dur !== undefined) out.durationS = dur;
  if (typeof v.thumbnail === 'string' && v.thumbnail.length <= 2048) {
    try { if (new URL(v.thumbnail).protocol === 'https:') out.thumbnail = v.thumbnail; } catch { /* */ }
  }
  if (v.verifiedArtist === true) out.verifiedArtist = true;
  return out;
}

const bad = (): never => { throw new Error('argomenti non validi'); };
const reqStr = (v: unknown, max: number): string => {
  const s = str(v, max);
  if (s === undefined) bad();
  return s as string;
};
const reqId = (v: unknown): number => {
  const n = num(v, 1, Number.MAX_SAFE_INTEGER);
  if (n === undefined || !Number.isInteger(n)) bad();
  return n as number;
};
const optTs = (v: unknown): number | undefined =>
  v === undefined ? undefined : num(v, 0, 4_102_444_800_000); // entro il 2100

// Validazione/sanitizzazione argomenti per i canali esposti da remoto.
// Canali non elencati: passano (la classificazione di accesso è in
// remoteGuards; qui si blindano solo le forme note e rischiose).
export function validateChannelArgs(channel: string, args: unknown[]): unknown[] {
  const a = [...args];
  switch (channel) {
    case IPC.settingsSet:
      a[0] = validateSettingsPatch(a[0]);
      return a;
    case IPC.search:
    case IPC.searchSuggest:
      a[0] = reqStr(a[0], 300);
      return a;
    case IPC.streamUrl:
    case IPC.loudness:
    case IPC.upNext:
      if (!isVideoId(a[0])) bad();
      return a;
    case IPC.playStream:
      if (!isVideoId(a[0])) bad();
      a[1] = reqStr(a[1] ?? '', 500);
      a[2] = reqStr(a[2] ?? '', 500);
      return a;
    case IPC.videoUrl:
      if (!isVideoId(a[0])) bad();
      if (a[1] !== undefined) a[1] = num(a[1], 0, 4320) ?? bad();
      return a;
    case IPC.lyrics:
      a[0] = reqStr(a[0], 500);
      a[1] = reqStr(a[1], 500);
      if (a[2] !== undefined) a[2] = num(a[2], 0, 24 * 3600) ?? bad();
      return a;
    case IPC.charts:
      a[0] = typeof a[0] === 'string' && /^[A-Za-z]{2}$/.test(a[0]) ? a[0].toUpperCase() : 'IT';
      return a;
    case IPC.albumTracks:
    case IPC.artistTop:
    case IPC.artistPage:
    case IPC.playlistTracks:
      a[0] = reqStr(a[0], 200);
      return a;
    case IPC.searchPick: {
      a[0] = reqStr(a[0], 300);
      if (!isObj(a[1]) || !isVideoId(a[1].videoId)) bad();
      const t = a[1] as Record<string, unknown>;
      a[1] = { videoId: t.videoId, artist: str(t.artist, 500), title: str(t.title, 500) };
      return a;
    }
    case IPC.downloadEnqueue: {
      const t = sanitizeTrackRef(a[0]);
      if (!t || !(isVideoId(t.videoId) || isAudiusId(t.videoId))) bad();
      a[0] = t;
      return a;
    }
    case IPC.playlistAddRef: {
      a[0] = reqId(a[0]);
      const t = sanitizeTrackRef(a[1]);
      if (!t) bad();
      a[1] = t;
      return a;
    }
    case IPC.libraryLikeRemote: {
      const t = sanitizeTrackRef(a[0]);
      if (!t) bad();
      a[0] = t;
      a[1] = bool(a[1]) ?? bad();
      if (a[2] !== undefined) a[2] = optTs(a[2]) ?? bad();
      return a;
    }
    case IPC.libraryRemoteEvent: {
      if (!isObj(a[0])) bad();
      const e = a[0] as Record<string, unknown>;
      const type = e.type;
      if (type !== 'play' && type !== 'skip' && type !== 'hide' && type !== 'download') bad();
      a[0] = {
        type,
        artist: reqStr(e.artist ?? '', 500),
        title: str(e.title, 500),
        videoId: isVideoId(e.videoId) ? e.videoId : undefined,
        thumbnail: typeof e.thumbnail === 'string' && e.thumbnail.length <= 2048
          && e.thumbnail.startsWith('https://') ? e.thumbnail : undefined,
        trackId: e.trackId === undefined ? undefined : reqId(e.trackId),
        ts: e.ts === undefined ? undefined : (optTs(e.ts) ?? bad()),
      };
      return a;
    }
    case IPC.libraryListen: {
      if (!isObj(a[0])) bad();
      const r = a[0] as Record<string, unknown>;
      // Forma ListenReport: numeri finiti e stringhe corte; il motore gusti
      // non deve ricevere NaN/Infinity che avvelenano i pesi per sempre.
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(r)) {
        if (typeof v === 'number') { if (!Number.isFinite(v) || Math.abs(v) > 1e9) bad(); out[k] = v; }
        else if (typeof v === 'string') out[k] = reqStr(v, 500);
        else if (typeof v === 'boolean') out[k] = v;
        else if (v === null || v === undefined) out[k] = v;
        else bad();
      }
      a[0] = out;
      return a;
    }
    case IPC.libraryTasteSeed: {
      if (!Array.isArray(a[0]) || a[0].length > 100) bad();
      a[0] = (a[0] as unknown[]).map((n) => reqStr(n, 200));
      return a;
    }
    case IPC.station:
    case IPC.radio:
    case IPC.autoplaylist: {
      // prev = scaletta già mostrata: cap e TrackRef sanitizzati
      const idx = channel === IPC.radio ? 2 : 1;
      if (channel === IPC.radio) {
        if (a[0] !== 'artist' && a[0] !== 'genre') bad();
        a[1] = reqStr(a[1], 300);
      } else a[0] = reqStr(a[0], 100);
      if (a[idx] !== undefined) {
        if (!Array.isArray(a[idx]) || (a[idx] as unknown[]).length > 500) bad();
        a[idx] = (a[idx] as unknown[]).map((t) => sanitizeTrackRef(t)).filter(Boolean);
      }
      return a;
    }
    case IPC.stationNext:
      if (!isVideoId(a[0])) bad();
      a[1] = reqStr(a[1] ?? '', 500);
      if (a[2] !== undefined) a[2] = reqStr(a[2], 300);
      return a;
    case IPC.usersCreate:
      a[0] = reqStr(a[0], 60).trim() || bad();
      return a;
    case IPC.usersRename:
      a[0] = reqId(a[0]);
      a[1] = reqStr(a[1], 60).trim() || bad();
      return a;
    case IPC.playlistCreate:
      a[0] = reqStr(a[0], 120).trim() || bad();
      if (a[1] !== 'cd-audio' && a[1] !== 'cd-mp3' && a[1] !== 'lista') a[1] = 'lista';
      return a;
    case IPC.playlistRename:
      a[0] = reqId(a[0]);
      a[1] = reqStr(a[1], 120).trim() || bad();
      return a;
    case IPC.playlistReorder: {
      a[0] = reqId(a[0]);
      if (!Array.isArray(a[1]) || a[1].length > 10_000) bad();
      a[1] = (a[1] as unknown[]).map((n) => reqId(n));
      return a;
    }
    case IPC.burnStart: {
      if (a[0] !== 'audio' && a[0] !== 'data') bad();
      a[1] = reqStr(a[1], 200);
      if (!Array.isArray(a[2]) || a[2].length > 200) bad();
      // Solo gli id contano (gli handler ri-risolvono dal DB): niente metadati fidati
      a[2] = (a[2] as unknown[]).map((t) => ({ id: reqId(isObj(t) ? t.id : t) }));
      a[3] = reqStr(a[3] ?? '', 200);
      return a;
    }
    case IPC.burnErase:
      a[0] = reqStr(a[0], 200);
      a[1] = bool(a[1]) ?? false;
      return a;
    case IPC.burnEject:
      a[0] = reqStr(a[0], 200);
      return a;
    case IPC.downloadRetry:
    case IPC.downloadDismiss:
      a[0] = reqStr(a[0], 200);
      return a;
    case IPC.issuesReport: {
      a[0] = reqStr(a[0], 60);
      if (!isObj(a[1])) bad();
      const d = a[1] as Record<string, unknown>;
      a[1] = {
        message: str(d.message, 1000), artist: str(d.artist, 500), title: str(d.title, 500),
        videoId: isVideoId(d.videoId) ? d.videoId : undefined,
        query: str(d.query, 300), healed: bool(d.healed),
      };
      if (a[2] !== undefined) a[2] = optTs(a[2]) ?? bad();
      return a;
    }
    case IPC.streamStats: {
      if (!Array.isArray(a[0]) || a[0].length > 500) bad();
      return a;
    }
    case IPC.uxTrack:
      a[0] = reqStr(a[0] ?? '', 80);
      return a;
    case IPC.playerState: {
      if (!isObj(a[0])) bad();
      const s = a[0] as Record<string, unknown>;
      a[0] = { title: str(s.title, 500), artist: str(s.artist, 500), playing: bool(s.playing) ?? false };
      return a;
    }
    case IPC.libraryRecent:
      if (a[0] !== undefined) a[0] = Math.min(500, Math.max(1, Math.floor(num(a[0], 1, 100_000) ?? bad())));
      return a;
    case IPC.libraryListenStats:
      a[0] = num(a[0], 0, 3650) ?? bad();
      return a;
    case IPC.libraryYearReview:
      a[0] = num(a[0], 2000, 2100) ?? bad();
      return a;
    default:
      return a;
  }
}
