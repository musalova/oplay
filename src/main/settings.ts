import { app } from 'electron';
import { join } from 'path';
import { mkdirSync, existsSync, readdirSync, rmdirSync, renameSync } from 'fs';
import { randomBytes } from 'crypto';
import type { Settings } from '../shared/types';
import { writeFileAtomic, readJsonWithBackup, snapshotBackup } from './fsAtomic';
import { planLibraryMigration } from './libMigration';

let settings: Settings;

// Cartella Musica di sistema — UNICO punto di accesso: la migrazione identità
// ragiona su Musica\MasterHype → Musica\OPLAY. L'override OPLAY_TEST_MUSIC_DIR
// esiste solo per i test e2e della migrazione in sandbox ed è IGNORATO nelle
// build pacchettizzate: in produzione vale sempre e solo il path di sistema.
export function musicBaseDir(): string {
  if (!app.isPackaged && process.env.OPLAY_TEST_MUSIC_DIR) return process.env.OPLAY_TEST_MUSIC_DIR;
  return app.getPath('music');
}

const defaults = (): Settings => ({
  libraryDir: join(musicBaseDir(), 'OPLAY'),
  audioQuality: '320',
  normalizeAudio: true,
  // OFF di default: il trim è distruttivo (cuoce silenceremove nel file e può
  // tagliare intro voluti); i gap dei CD audio li gestisce il burning.
  trimSilence: false,
  burnSpeed: 0,
  country: 'IT',
  lastfmApiKey: '',
  spotifyClientId: '',
  spotifyClientSecret: '',
  spotifyConnected: false,
  spotifyRefreshToken: '',
  autoUpdateTools: true,
  remoteEnabled: true,
  remoteToken: '',
  remotePort: 48484,
  keepAwake: true, // il PC è il server di casa: non deve dormire mentre serve
  autostart: true, // il telefono dipende dal server del PC: avvia con Windows
  currentUser: 1,  // profilo attivo sul PC (creato dalla migrazione in db.ts)
  updateUrl: '',   // feed aggiornamenti (EXE + APK): vuoto = DEFAULT_UPDATE_FEED
  autoUpdateApp: true,
});

// Whitelist sulle chiavi di defaults(): un patch con chiavi arbitrarie (da
// remoto il body arriva a ~5MB) si annidava in settings.json e il file —
// riscritto interamente a ogni salvataggio — cresceva per sempre. Il filtro
// vale anche per il file letto al boot: le chiavi piantate in passato muoiono
// al primo avvio.
let knownKeys: Set<string> | undefined;
const pickKnown = (obj: unknown): Partial<Settings> => {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  knownKeys ??= new Set(Object.keys(defaults()));
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(obj)) if (knownKeys.has(k)) out[k] = (obj as Record<string, unknown>)[k];
  return out as Partial<Settings>;
};

// Rinomina della cartella musica decisa in initSettings ma con rewrite dei
// file_path ancora da eseguire (il DB non è aperto a quel punto: lo consuma
// runLibraryPathMigration in index.ts subito dopo initDb — one-shot).
let pendingLibRewrite: { from: string; to: string } | null = null;
export function consumeLibRewrite(): { from: string; to: string } | null {
  const p = pendingLibRewrite;
  pendingLibRewrite = null;
  return p;
}

export function initSettings(): Settings {
  const dir = app.getPath('userData');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'settings.json');
  // File corrotto (blackout a metà scrittura, disco pieno): si ripiega sulla
  // copia dell'ultimo avvio riuscito invece di azzerare tutto — cartella
  // libreria, chiavi Spotify/Last.fm e codice del PC sopravvivono.
  const loaded = readJsonWithBackup<unknown>(file);
  const saved = loaded && loaded.value && typeof loaded.value === 'object' && !Array.isArray(loaded.value)
    ? loaded.value as Partial<Settings> : {};
  settings = { ...defaults(), ...pickKnown(saved) };
  if (loaded?.fromBackup) writeFileAtomic(file, JSON.stringify(settings, null, 2)); // ripara il principale
  else if (loaded) snapshotBackup(file);
  // Migrazione identità MasterHype→OPLAY: la musica scaricata viveva in
  // Musica\MasterHype. Vale solo per chi non ha MAI personalizzato la cartella
  // (chi l'ha scelta a mano la tiene, com'è giusto). La rinomina è istantanea
  // (stessa unità) e i file_path nel DB vengono riscritti da
  // runLibraryPathMigration() in index.ts — fino ad allora il rewrite resta
  // pendente qui. Se il rename fallisce (file aperti in Explorer, antivirus)
  // si resta sulla vecchia cartella e la si fissa in settings: niente musica
  // "sparita" in nessun caso.
  const musicDir = musicBaseDir();
  const legacyLib = join(musicDir, 'MasterHype');
  const freshLib = join(musicDir, 'OPLAY');
  // Il gate copre anche il legacy materializzato: qualsiasi salvataggio di
  // impostazioni nell'era MasterHype scriveva il libraryDir EFFETTIVO nel
  // file — non è una personalizzazione, è lo stesso default di allora
  // congelato. Senza questo la migrazione non scattava MAI per chiunque
  // avesse toccato una qualsiasi impostazione prima del rebrand (caso reale).
  if (settings.libraryDir === freshLib || settings.libraryDir === legacyLib) {
    try {
      const freshThere = existsSync(freshLib);
      const plan = planLibraryMigration(
        typeof saved.libraryDir === 'string' ? saved.libraryDir : undefined,
        freshLib, legacyLib,
        {
          legacyExists: existsSync(legacyLib),
          freshExists: freshThere,
          freshEmpty: freshThere ? readdirSync(freshLib).length === 0 : false,
        },
      );
      if (plan.action === 'migrate' || plan.action === 'migrate-clean-fresh') {
        try {
          if (plan.action === 'migrate-clean-fresh') rmdirSync(freshLib);
          renameSync(legacyLib, freshLib);
          pendingLibRewrite = { from: legacyLib, to: freshLib };
          if (settings.libraryDir === legacyLib) {
            settings.libraryDir = freshLib; // legacy materializzato: ripunta alla cartella nuova
            writeFileAtomic(file, JSON.stringify(settings, null, 2));
          }
        } catch {
          settings.libraryDir = legacyLib; // rename impossibile: si resta dove la musica c'è
          writeFileAtomic(file, JSON.stringify(settings, null, 2));
        }
      }
    } catch { /* stat fallita: niente migrazione, il default nuovo vale da sé */ }
  }
  // Un disco removibile sparito non deve impedire l'avvio dell'app
  try { mkdirSync(settings.libraryDir, { recursive: true }); } catch { /* drive mancante */ }
  // Token di pairing per il server LAN: generato una volta, poi stabile
  if (!settings.remoteToken) {
    settings.remoteToken = randomBytes(12).toString('base64url'); // 16 caratteri (96 bit): è la credenziale admin su HTTP LAN
    writeFileAtomic(file, JSON.stringify(settings, null, 2));
  }
  return settings;
}

export function getSettings(): Settings {
  return settings;
}

// Notifica i cambi di impostazioni (es. restart del server remoto al toggle)
export let onSettingsChanged: (patch: Partial<Settings>) => void = () => {};
export function setSettingsChangedHook(fn: (patch: Partial<Settings>) => void): void {
  onSettingsChanged = fn;
}

export function setSettings(patch: Partial<Settings>): Settings {
  const clean = pickKnown(patch);
  if (!Object.keys(clean).length) return settings; // solo chiavi ignote: niente da salvare
  settings = { ...settings, ...clean };
  writeFileAtomic(join(app.getPath('userData'), 'settings.json'), JSON.stringify(settings, null, 2));
  // Drive removibile assente: non deve far fallire il salvataggio delle altre opzioni
  if (clean.libraryDir) try { mkdirSync(settings.libraryDir, { recursive: true }); } catch { /* */ }
  try { onSettingsChanged(clean); } catch { /* hook non deve rompere il salvataggio */ }
  return settings;
}
