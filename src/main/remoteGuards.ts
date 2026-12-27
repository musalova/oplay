// Guardie pure (niente electron) del server remoto — testabili in vitest.
import { AUDIO_EXTS, DESKTOP_ONLY_SETTINGS, SECRET_SETTINGS, IPC } from '../shared/types';
import { sanitizeFilename } from '../shared/filename';

export { DESKTOP_ONLY_SETTINGS, SECRET_SETTINGS };

// Le liste DESKTOP_ONLY_SETTINGS/SECRET_SETTINGS vivono in shared/types
// (fonte unica col renderer). updateUrl da remoto = il PC installerebbe un
// EXE arbitrario; currentUser aggirerebbe users:setCurrent; token/porta/
// server staccherebbero gli altri dispositivi; libraryDir farebbe scrivere
// file ovunque; le credenziali account si impostano solo dal desktop.

// Placeholder mostrato al posto del segreto: la UI salva i campi così come li
// riceve → in scrittura va strippato o sovrascriverebbe il segreto vero.
export const REDACTED = '••••••••';

// Copia delle Settings per un chiamante remoto (qualsiasi livello: anche un
// telefono autenticato col codice admin non deve ritrovarselo in localStorage).
export function redactRemoteSettings(s: unknown): unknown {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return s;
  const out: Record<string, unknown> = { ...(s as Record<string, unknown>) };
  for (const k of SECRET_SETTINGS) if (typeof out[k] === 'string' && out[k]) out[k] = REDACTED;
  return out;
}

export function sanitizeRemoteSettings(patch: unknown): Record<string, unknown> {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return {};
  const out: Record<string, unknown> = { ...(patch as Record<string, unknown>) };
  for (const k of DESKTOP_ONLY_SETTINGS) delete out[k];
  // Segreti mai scrivibili da remoto, placeholder o valore vero che sia:
  // un device pairato non sostituisce refresh token/chiavi dell'account.
  for (const k of SECRET_SETTINGS) delete out[k];
  return out;
}

// Nome file di un upload dal telefono: solo il basename, estensione audio
// ammessa (AUDIO_EXTS condiviso con l'import — un'ext accettata qui DEVE
// essere importabile o l'upload viene scartato a 0 dopo il trasferimento),
// caratteri riservati di Windows rimossi. null = rifiutato.
export function safeUploadName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const base = raw.split(/[\\/]/).pop() ?? '';
  const lower = base.toLowerCase();
  const ext = AUDIO_EXTS.find((e) => lower.endsWith(e));
  if (!ext) return null;
  // Stem ripulito col sanitize unico (nomi riservati, punti finali, unicode);
  // il tetto 150 include l'estensione: prima slice(0,150) poteva tagliarla
  // e far rifiutare upload legittimi con nomi lunghi.
  const stem = sanitizeFilename(base.slice(0, base.length - ext.length).replace(/^\.+/, ''), { maxLength: 150 - ext.length });
  return stem ? `${stem}${base.slice(base.length - ext.length)}` : null;
}

// ---- Allowlist canali remoti con livelli (Fase 1.1) ----
// Prima: deny-list (tutto consentito tranne 3 canali + admin-only) — ogni
// nuovo handler nasceva esposto a qualsiasi device pairato. Ora default-deny:
// un canale non classificato qui NON è chiamabile da remoto (resta desktop
// via IPC). Livelli:
//   bootstrap = device pairato non ancora legato a un profilo (gate "Chi sei?")
//   device    = device legato a un profilo (o admin)
//   admin     = solo codice condiviso del PC
// Azioni fisiche/globali (burn, rimozione libreria condivisa, gestione coda
// download, export su disco del PC, check update, creazione profili) stanno
// ad admin: un device token vale per UN profilo, non per il PC intero.

export type RemoteLevel = 'bootstrap' | 'device' | 'admin';

export const REMOTE_CHANNEL_LEVELS: Readonly<Record<string, RemoteLevel>> = {
  // Bootstrap: scelta profilo del device appena pairato
  [IPC.usersList]: 'bootstrap',
  [IPC.deviceClaim]: 'bootstrap',
  [IPC.deviceWhoami]: 'bootstrap',
  // Admin: gestione PC/profili/device, azioni fisiche o globali
  [IPC.usersCreate]: 'admin',
  [IPC.usersRename]: 'admin',
  [IPC.usersRemove]: 'admin',
  [IPC.deviceList]: 'admin',
  [IPC.deviceRevoke]: 'admin',
  [IPC.deviceRevokeAll]: 'admin',
  [IPC.deviceSetUser]: 'admin',
  [IPC.deviceRegister]: 'admin',
  [IPC.pairingOpen]: 'admin',
  [IPC.pairingStatus]: 'admin',
  [IPC.pairingCode]: 'admin',
  [IPC.remoteInfo]: 'admin',
  [IPC.burnStart]: 'admin',
  [IPC.burnErase]: 'admin',
  [IPC.burnEject]: 'admin',
  [IPC.libraryRemove]: 'admin',
  [IPC.libraryRestore]: 'admin',
  [IPC.downloadRetry]: 'admin',
  [IPC.downloadDismiss]: 'admin',
  [IPC.downloadClear]: 'admin',
  [IPC.playlistExport]: 'admin',
  [IPC.issuesClear]: 'admin',
  [IPC.issuesExport]: 'admin',
  [IPC.issuesStats]: 'admin',
  [IPC.issuesReportText]: 'admin',
  [IPC.backupExport]: 'admin',
  [IPC.appUpdateCheck]: 'admin',
  [IPC.testLastfm]: 'admin',
  [IPC.spotifyImport]: 'admin',
  // Device legato: tutto il resto dell'esperienza del proprio profilo
  [IPC.settingsGet]: 'device',
  [IPC.settingsSet]: 'device',
  [IPC.search]: 'device',
  [IPC.searchSuggest]: 'device',
  [IPC.streamUrl]: 'device',
  [IPC.playStream]: 'device',
  [IPC.videoUrl]: 'device',
  [IPC.loudness]: 'device',
  [IPC.searchPick]: 'device',
  [IPC.lyrics]: 'device',
  [IPC.upNext]: 'device',
  [IPC.charts]: 'device',
  [IPC.albumTracks]: 'device',
  [IPC.artistTop]: 'device',
  [IPC.artistPage]: 'device',
  [IPC.playlistTracks]: 'device',
  [IPC.downloadEnqueue]: 'device',
  [IPC.downloadList]: 'device',
  [IPC.libraryList]: 'device',
  [IPC.libraryStats]: 'device',
  [IPC.libraryListenStats]: 'device',
  [IPC.libraryYearReview]: 'device',
  [IPC.libraryLike]: 'device',
  [IPC.libraryPlay]: 'device',
  [IPC.librarySkip]: 'device',
  [IPC.libraryRecent]: 'device',
  [IPC.libraryLikeRemote]: 'device',
  [IPC.libraryRemoteLikes]: 'device',
  [IPC.libraryRemoteEvent]: 'device',
  [IPC.libraryTaste]: 'device',
  [IPC.libraryTasteReset]: 'device',
  [IPC.libraryListen]: 'device',
  [IPC.libraryTasteSeed]: 'device',
  [IPC.libraryNegative]: 'device',
  [IPC.libraryAffinity]: 'device',
  [IPC.libraryCooc]: 'device',
  [IPC.libraryGenreKnowledge]: 'device', // sola lettura: mappa artista→generi, stessa sensibilità dei co-ascolti
  [IPC.libraryContextGrid]: 'device',
  [IPC.libraryCover]: 'device',
  [IPC.recOnboard]: 'device',
  [IPC.uxTrack]: 'device',
  [IPC.playlistList]: 'device',
  [IPC.playlistCreate]: 'device',
  [IPC.playlistDelete]: 'device',
  [IPC.playlistRename]: 'device',
  [IPC.playlistAdd]: 'device',
  [IPC.playlistRemove]: 'device',
  [IPC.playlistMove]: 'device',
  [IPC.playlistReorder]: 'device',
  [IPC.playlistAddRef]: 'device',
  [IPC.recommend]: 'device',
  [IPC.station]: 'device',
  [IPC.stationNext]: 'device',
  [IPC.radio]: 'device',
  [IPC.autoplaylist]: 'device',
  [IPC.trends]: 'device',
  [IPC.trendsRefresh]: 'device',
  [IPC.burnDrives]: 'device',
  [IPC.spotifyStatus]: 'device',
  [IPC.playerState]: 'device',
  [IPC.issuesReport]: 'device',
  [IPC.streamStats]: 'device',
  [IPC.backupImport]: 'device',
  [IPC.backupData]: 'device',
  [IPC.prefsGet]: 'device',
  [IPC.prefsSet]: 'device',
  [IPC.usersCurrent]: 'device',
  [IPC.appInfo]: 'device',
  [IPC.appUpdateStatus]: 'device',
};

// Canali IPC volutamente NON remoti (desktop-only o eventi broadcast):
// elencati per il test matrice — un nuovo canale IPC deve finire o qui o
// nell'allowlist, mai esposto per dimenticanza.
export const DESKTOP_ONLY_CHANNELS: ReadonlySet<string> = new Set([
  IPC.settingsEvent, IPC.downloadEvent, IPC.downloadResolveReq, IPC.downloadResolveReply,
  IPC.libraryImport, IPC.libraryChanged, IPC.burnEvent, IPC.spotifyAuth,
  IPC.openFolder, IPC.pickFolder, IPC.mediaKey, IPC.pairingUsed, IPC.prefsEvent,
  IPC.usersSetCurrent, IPC.appUpdateInstall, IPC.appUpdateEvent,
]);

export function remoteChannelLevel(channel: unknown): RemoteLevel | null {
  if (typeof channel !== 'string') return null;
  return REMOTE_CHANNEL_LEVELS[channel] ?? null;
}

// auth: admin = codice condiviso; bound = device legato a un profilo.
export function canRemoteCall(
  channel: unknown,
  auth: { admin: boolean; bound: boolean },
): boolean {
  const level = remoteChannelLevel(channel);
  if (!level) return false; // default-deny
  if (auth.admin) return true;
  if (level === 'admin') return false;
  if (level === 'bootstrap') return true;
  return auth.bound;
}

// ---- CORS / pairing (Fase 1.4) ----
// Origini ammesse a leggere le risposte: la UI servita dal PC stesso
// (same-origin), la WebView Android (http://localhost) e le varianti
// Capacitor. Una pagina web arbitraria sulla LAN non deve poter leggere
// /pair (token) né le API: niente più Access-Control-Allow-Origin: *.
export function corsOriginAllowed(origin: string | undefined, host: string | undefined): boolean {
  if (!origin) return true; // client non-browser (curl, plugin nativi): niente CORS da applicare
  try {
    const o = new URL(origin);
    if (host && o.host === host) return true; // UI servita dal PC
    if (o.hostname === 'localhost' || o.hostname === '127.0.0.1') return true; // WebView Capacitor
    return false;
  } catch {
    return false;
  }
}

// /pair richiede un header custom: una pagina web ostile può fare una POST
// "semplice" cross-origin ma non può aggiungere header senza preflight, e il
// preflight ora fallisce per origini non ammesse. Doppia difesa con Origin.
export const PAIR_HEADER = 'x-mh-pair';
export function pairRequestAllowed(
  headers: Record<string, string | string[] | undefined>,
  host: string | undefined,
): boolean {
  if (headers[PAIR_HEADER] !== '1') return false;
  const origin = headers.origin;
  return corsOriginAllowed(typeof origin === 'string' ? origin : undefined, host);
}
