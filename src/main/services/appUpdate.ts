// Auto-aggiornamento dell'app desktop (EXE) da un feed HTTP(S) generico:
// una cartella statica su un server qualsiasi (VPS, R2/S3 pubblico, Netlify…)
// con i file prodotti da `npm run release` → release/feed/:
//   latest.yml                 (manifest electron-builder: versione + sha512)
//   MasterHype-Setup-X.Y.Z.exe (+ .blockmap per il download differenziale)
//   app-update.json + OPLAY-Android.apk  (stesso feed per i telefoni)
// "Privato ma pubblico": il feed è raggiungibile da ovunque ma basta un path
// non indovinabile (es. https://server/mh-8f3k2…/) per non esporlo a caso.
//
// Flusso: check a boot (+ ogni 6h) → download in background → 'ready' →
// l'utente sceglie "Riavvia e aggiorna" oppure si installa in silenzio alla
// prossima uscita dal tray. Mai durante una masterizzazione.

import { app } from 'electron';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { autoUpdater } from 'electron-updater';
import { getSettings } from '../settings';
import { isBurning } from './burner';
import { report } from './telemetry';
import { DEFAULT_UPDATE_FEED, normalizeFeed } from '../../shared/updateFeed';
import { IPC } from '../../shared/types';
import type { AppUpdateState } from '../../shared/types';
import { verifySelfSigned } from './selfSignedVerify';

type NotifyFn = (channel: string, payload: unknown) => void;
let notify: NotifyFn = () => {};
let beforeQuit: () => void = () => {};
let lastReportedUpdateError = '';

// In dev (electron .) app.getVersion() legge la package.json di Electron
// ("45.x"), non la nostra: la versione vera sta nella package.json della root.
// Attenzione al percorso: `electron .` → appPath = root, ma gli audit e gli
// smoke test lanciano `electron out/main/index.js` → appPath = out/main e la
// package.json della root sta due livelli sopra (o accanto a __dirname).
export function appVersion(): string {
  if (app.isPackaged) return app.getVersion();
  for (const candidate of [
    join(app.getAppPath(), 'package.json'),
    join(__dirname, '..', '..', 'package.json'),
  ]) {
    try {
      const v = JSON.parse(readFileSync(candidate, 'utf8')).version as string | undefined;
      if (v) return v;
    } catch { /* prova il prossimo */ }
  }
  return app.getVersion();
}

let state: AppUpdateState = { phase: 'idle', current: '' };
let wired = false;
let checking = false;

function setState(p: Partial<AppUpdateState>): void {
  state = { ...state, ...p, current: appVersion() };
  notify(IPC.appUpdateEvent, state);
}

export function appUpdateState(): AppUpdateState {
  return { ...state, current: appVersion(), feed: feedUrl() || undefined };
}

export function feedUrl(): string {
  // updateUrl invalido/non fidato (es. http:// non-loopback) → default sicuro:
  // meglio aggiornare dal feed GitHub che restare senza security updates.
  return normalizeFeed(getSettings().updateUrl) || DEFAULT_UPDATE_FEED;
}

function wire(): void {
  if (wired) return;
  wired = true;
  autoUpdater.autoDownload = true;
  // Uscita dal tray con update pronto → installazione silenziosa
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowDowngrade = false;
  autoUpdater.logger = null;
  // Verifica firma self-signed aware: il verifier stock accetta solo catene
  // fidate dal sistema — impossibile per un cert autofirmato → scartava OGNI
  // update dopo averlo scaricato (v. selfSignedVerify.ts). SENZA questo
  // override gli aggiornamenti PC non si installano mai.
  (autoUpdater as unknown as { verifyUpdateCodeSignature: typeof verifySelfSigned }).verifyUpdateCodeSignature = verifySelfSigned;
  autoUpdater.on('checking-for-update', () => setState({ phase: 'checking', msg: undefined }));
  autoUpdater.on('update-available', (i) => setState({ phase: 'downloading', version: i.version, pct: 0, notes: typeof i.releaseNotes === 'string' ? i.releaseNotes : undefined }));
  autoUpdater.on('update-not-available', () => setState({ phase: 'uptodate', version: undefined, pct: undefined }));
  autoUpdater.on('download-progress', (p) => setState({ phase: 'downloading', pct: Math.max(0, Math.min(1, p.percent / 100)) }));
  autoUpdater.on('update-downloaded', (i) => {
    setState({ phase: 'ready', version: i.version, pct: 1 });
    report('generic', { message: `aggiornamento ${i.version} scaricato — si installa al riavvio` });
  });
  autoUpdater.on('error', (e) => {
    const msg = e?.message?.split('\n')[0]?.slice(0, 200) ?? String(e);
    setState({ phase: 'error', msg });
    // Senza questa riga gli errori di update erano invisibili (solo UI
    // transitoria): il rifiuto della firma self-signed è rimasto muto per una
    // settimana. Dedup per messaggio: il check ogni 6h non deve inondare.
    if (msg && msg !== lastReportedUpdateError) {
      lastReportedUpdateError = msg;
      report('update', { message: msg });
    }
  });
}

// manual=true: risponde sempre con uno stato esplicito (anche 'disabled').
export async function checkAppUpdate(manual = false): Promise<AppUpdateState> {
  if (!app.isPackaged) { setState({ phase: 'disabled', msg: 'versione di sviluppo: aggiornamenti solo sull\'app installata' }); return appUpdateState(); }
  const feed = feedUrl();
  if (!feed) { setState({ phase: 'disabled', msg: 'nessun server aggiornamenti configurato' }); return appUpdateState(); }
  if (!manual && getSettings().autoUpdateApp === false) { setState({ phase: 'idle' }); return appUpdateState(); }
  // Già scaricato/in download: un nuovo giro non deve azzerare lo stato
  if (state.phase === 'ready' || state.phase === 'downloading' || checking) return appUpdateState();
  checking = true;
  try {
    wire();
    autoUpdater.setFeedURL({ provider: 'generic', url: feed });
    await autoUpdater.checkForUpdates();
  } catch (e) {
    setState({ phase: 'error', msg: (e instanceof Error ? e.message : String(e)).split('\n')[0].slice(0, 200) });
  } finally {
    checking = false;
  }
  return appUpdateState();
}

// "Riavvia e aggiorna": installazione silenziosa + riavvio automatico.
export function installAppUpdate(): void {
  if (state.phase !== 'ready') throw new Error('nessun aggiornamento pronto');
  if (isBurning()) throw new Error('masterizzazione in corso — aggiorna quando ha finito');
  beforeQuit(); // tray-resident: senza il flag la X/quit verrebbe intercettata
  setImmediate(() => autoUpdater.quitAndInstall(true, true));
}

// Installazione automatica quando è sicuro. Motivazione: questa app è un
// server tray-resident che gira 24/7 — se l'installazione aspetta un click
// dell'utente o l'uscita volontaria non avviene MAI (caso reale: installazione
// ferma mesi a 0.5.41 con update scaricati ignorati). Due finestre sicure:
//  1. BOOT da autostart (wasOpenedAtLogin): il PC è appena ripartito, nulla
//     suona ancora — se l'update era già scaricato si installa dopo 60s di
//     grazia. Solo autostart: un avvio manuale è intenzionale (l'utente vuole
//     ascoltare ORA) e non va interrotto.
//  2. ORE QUIETE (04:00-05:00): update pronto + nessuna masterizzazione →
//     installa. Gli aggiornamenti sono rari; il downtime è ~30s.
function maybeAutoInstall(reason: string): void {
  if (state.phase !== 'ready' || isBurning()) return;
  try {
    report('generic', { message: `auto-install aggiornamento ${state.version ?? ''} (${reason})` });
    installAppUpdate();
  } catch { /* già in corso o non pronto: al prossimo giro */ }
}

export function initAppUpdate(n: NotifyFn, onBeforeQuit: () => void): void {
  notify = n;
  beforeQuit = onBeforeQuit;
  // Primo check a boot assestato, poi ogni 6h (il PC resta acceso settimane)
  setTimeout(() => { void checkAppUpdate(); }, 20_000);
  setInterval(() => { void checkAppUpdate(); }, 6 * 3600_000);
  // Finestra 1: boot da autostart con update già scaricato — il check dei 20s
  // lo trova 'ready' quasi subito (è in cache locale); 60s di grazia e via.
  // wasOpenedAtLogin discrimina l'avvio automatico da quello manuale.
  if (app.isPackaged && app.getLoginItemSettings().wasOpenedAtLogin) {
    setTimeout(() => maybeAutoInstall('boot-autostart'), 80_000);
  }
  // Finestra 2: ore quiete, controllo ogni 15min — scatta una sola volta per
  // update perché l'installazione riavvia l'app.
  setInterval(() => {
    const h = new Date().getHours();
    if (h === 4) maybeAutoInstall('ore-quiete');
  }, 15 * 60_000);
}
