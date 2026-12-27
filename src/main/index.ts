import { app, BrowserWindow, protocol, shell, dialog, globalShortcut, net, Tray, Menu, nativeImage, ipcMain, powerMonitor, session, screen } from 'electron';
import { join, dirname } from 'path';
import { pathToFileURL } from 'url';
import { initDb, getDb } from './db';
import { initSettings, getSettings, setSettings, consumeLibRewrite, setSettingsChangedHook, musicBaseDir } from './settings';
import { registerIpc } from './ipc';
import { setNotifier } from './services/downloader';
import { setRendererResolveSender } from './services/rendererResolve';
import { setBurnNotifier, isBurning } from './services/burner';
import { maybeUpdateYtDlp } from './services/updater';
import { prefetchFfmpegTools } from './services/ffmpegProvision';
import { getTrack } from './services/library';
import { startRemoteServer, restartRemoteServer, remoteBroadcast, registerRemoteInfoHandler, updateDirs, applyKeepAwake } from './remote';
import { setPairNotifier } from './pairing';
import { setPlayerStateListener, setHandlersNotifier, setApkInfoProvider } from './handlers';
import { restoreQueue } from './services/downloader';
import { initAppUpdate, checkAppUpdate, appUpdateState, installAppUpdate } from './services/appUpdate';
import { findUpdateSource } from './update';
import { allowedNavigation } from './navGuard';
import { statSync, existsSync, renameSync, readdirSync, rmdirSync } from 'fs';
import { IPC } from '../shared/types';
import { gsDecode } from '../shared/eqRelay';
import { rewritePathUnder } from './libMigration';
import { shouldShowStartupShowcase, splashFinishReason, isSplashReady, shouldRevealSplash, SPLASH_TIMEOUT_MS, SPLASH_READY_TIMEOUT_MS } from './splash';

// ============================================================================
// Migrazione identità MasterHype → OPLAY (una tantum, primo avvio della nuova
// versione). TUTTI i dati dell'app — impostazioni, DB libreria/gusti, cover,
// coda download, binari yt-dlp aggiornati — vivono in %APPDATA%\<nome app>.
// Cambiando productName il default diventa %APPDATA%\OPLAY: senza migrazione
// ogni utente ripartirebbe da zero. La vecchia cartella viene RINOMINATA
// (stessa unità = operazione istantanea, nessuna copia di gigabyte).
// Se il rename fallisce (file bloccati) si continua a usare il vecchio
// percorso per sempre: zero perdita in ogni caso. Va eseguita qui, a livello
// di modulo: tutti i consumer risolvono userData lazy (verificato: nessun
// modulo la cattura in cima al file).
// ============================================================================
try {
  const target = app.getPath('userData');
  // Sibling di userData (NON app.getPath('appdata')): in produzione è lo
  // stesso, ma con --user-data-dir=... (test/audit isolati) la ricerca
  // resta dentro la sandbox e non tocca MAI i dati veri.
  const legacy = join(dirname(target), 'MasterHype');
  // Timing misurato: a questo punto Chromium ha già creato la cartella
  // userData ma è ancora VUOTA (Cache/GPUCache compaiono dopo il ready).
  // Quindi: target inesistente O vuota + legacy esistente → rinomina intera
  // (istantanea, stessa unità). Target già popolata = migrazione già fatta o
  // installazione fresca avviata: non toccare niente.
  if (existsSync(legacy)) {
    const targetThere = existsSync(target);
    const targetEmpty = targetThere && readdirSync(target).length === 0;
    if (!targetThere || targetEmpty) {
      try {
        if (targetEmpty) rmdirSync(target);
        renameSync(legacy, target);
      } catch {
        // rename impossibile (lock rarissimi): si continua a usare il vecchio
        // percorso per sempre — zero perdita in ogni caso.
        try { app.setPath('userData', legacy); } catch { /* */ }
      }
    } else {
      // Caso reale misurato sul campo: Chromium può popolare target PRIMA che
      // questo modulo giri (cache/GPU) — il requisito "target vuota" non si
      // avvera mai e la migrazione muore in silenzio: l'utente riparte da
      // zero coi dati intatti nella cartella vecchia. Fallback robusto: se la
      // legacy ha dati veri (data/masterhype.db) e il target NO, fondi gli
      // elementi legacy dentro target uno a uno (sposta solo ciò che manca:
      // un db più nuovo nel target non viene mai sovrascritto).
      const legacyDb = join(legacy, 'data', 'masterhype.db');
      const targetDb = join(target, 'data', 'masterhype.db');
      if (existsSync(legacyDb) && !existsSync(targetDb)) {
        try {
          for (const item of readdirSync(legacy)) {
            const dst = join(target, item);
            if (!existsSync(dst)) renameSync(join(legacy, item), dst);
          }
          // Cache/residuati legacy non migrati: restano nella vecchia cartella,
          // inerti — niente perdita (i dati veri sono tutti nel target ora).
        } catch {
          try { app.setPath('userData', legacy); } catch { /* */ }
        }
      }
    }
  }
} catch { /* mai bloccare l'avvio per la migrazione */ }

protocol.registerSchemesAsPrivileged([
  { scheme: 'media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true, bypassCSP: false } },
]);

// Player musicale: play() deve poter partire anche dopo l'attesa di streamUrl()
// (l'autoplay policy standard scade ~5s dopo il click -> anteprime mute)
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false; // vero solo da "Esci" nel tray: la X chiude in tray (il server del telefono deve restare vivo)
let nowPlaying = { title: '', artist: '', playing: false, remote: false };

function send(channel: string, payload: unknown): void {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
  remoteBroadcast(channel, payload); // anche i client remoti (telefono) ricevono gli eventi
}

// Apertura nel browser di sistema solo per schemi sicuri: un link file://
// avvierebbe eseguibili locali e schemi custom (javascript:, intent:,
// ms-word:) raggiungerebbero handler arbitrari del sistema operativo.
function openExternalSafe(url: string): void {
  try {
    const p = new URL(url).protocol;
    if (p === 'http:' || p === 'https:' || p === 'mailto:') void shell.openExternal(url);
  } catch { /* URL non parsabile: niente apertura */ }
}

// Tray: icona nell'area notifiche con controlli rapidi e brano corrente nel tooltip
function createTray(): void {
  const iconPath = app.isPackaged
    ? join(process.resourcesPath, 'icon.png')
    : join(__dirname, '../../resources/icon.png');
  const img = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.setToolTip('OPLAY');
  tray.on('click', () => revealWithShowcase());
  rebuildTrayMenu();
}

function rebuildTrayMenu(): void {
  if (!tray) return;
  const np = nowPlaying.title ? `${nowPlaying.title} — ${nowPlaying.artist}${nowPlaying.remote ? ' (telefono)' : ''}` : 'Nessuna traccia';
  tray.setToolTip(nowPlaying.title ? `OPLAY · ${np}` : 'OPLAY');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: np, enabled: false },
    { type: 'separator' },
    { label: nowPlaying.playing ? 'Pausa' : 'Riproduci', click: () => send(IPC.mediaKey, 'toggle') },
    { label: 'Successivo', click: () => send(IPC.mediaKey, 'next') },
    { label: 'Precedente', click: () => send(IPC.mediaKey, 'prev') },
    { type: 'separator' },
    { label: 'Mostra OPLAY', click: () => revealWithShowcase() },
    ...(appUpdateState().phase === 'ready'
      ? [{ label: `Riavvia e aggiorna a ${appUpdateState().version ?? 'nuova versione'}`, click: () => { try { installAppUpdate(); } catch (e) { dialog.showErrorBox('Aggiornamento', e instanceof Error ? e.message : String(e)); } } }]
      : []),
    { label: 'Esci', click: () => { quitting = true; app.quit(); } },
  ]));
}


// Splash showcase desktop: finestra separata senza cornice col video logo.
// Il video È la schermata di caricamento iniziale: finestra principale
// nascosta in preparazione parallela, reveal solo a renderer pronto
// (Home renderizzata + essenziali noti, flag __oplayAppReady) E video
// finito/saltato; se il caricamento dura di più, splash in loop con stato
// Caricamento (tetto anti-blocco SPLASH_READY_TIMEOUT_MS). Video a OGNI apertura: primo avvio
// E riapertura dopo la X (che nasconde in tray, processo vivo per il server
// telefono) via icona/second-instance/tray. Se la finestra è già visibile
// è solo un focus, non una riapertura: niente video. Opt-out: setting
// startupShowcase. Alla chiusura nessun video, mai.
let splashWin: BrowserWindow | null = null;
function showcaseDir(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'showcase')
    : join(__dirname, '../../resources/showcase');
}
function revealMainWindow(): void {
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
}
// Riapertura da tray/icona: se nascosta (X → tray) è una nuova apertura →
// showcase di nuovo, poi finestra vera. Già visibile → solo focus.
function goHome(): void {
  // Prima pagina a ogni apertura = Home, mai l'ultima vista (tray/icona).
  if (win && !win.isDestroyed()) {
    void win.webContents.executeJavaScript("window.dispatchEvent(new Event('oplay:open-home'))").catch(() => {});
  }
}
function revealWithShowcase(): void {
  if (!win || win.isDestroyed()) return;
  if (splashWin && !splashWin.isDestroyed()) { splashWin.focus(); return; }
  goHome();
  if (win.isVisible() && !win.isMinimized()) { win.focus(); return; }
  if (!showStartupShowcase(revealMainWindow)) revealMainWindow();
}
function showStartupShowcase(onDone: () => void): boolean {
  if (splashWin && !splashWin.isDestroyed()) return true; // già in corso
  const dir = showcaseDir();
  const page = join(dir, 'splash.html');
  const video = join(dir, 'oplay-showcase.mp4');
  // Audit CDP: niente showcase — la finestra principale nascosta dietro lo
  // splash (fino a 12s) viene strozzata da Chromium (rAF ~2fps) e ogni
  // misura temporale dell'audit diventa artefatto. Stesso segnale dei
  // debug globals: nessun utente reale lancia con --remote-debugging-port.
  const underAudit = process.argv.some((a) => a.startsWith('--remote-debugging-port'));
  if (!shouldShowStartupShowcase({
    enabled: underAudit ? false : getSettings().startupShowcase,
    assetExists: existsSync(page) && existsSync(video),
    isMainDesktopLaunch: true,
  })) return false;
  // Dimensioni finali SUBITO, in coordinate logiche del display primario
  // (DPI-aware): niente finestra che nasce piccola e si ridimensiona a
  // video partito (bug "un quarto di rettangolo poi si aggiusta").
  const work = screen.getPrimaryDisplay().workArea;
  const width = Math.min(960, work.width);
  const height = Math.min(540, work.height);
  const bounds = {
    x: work.x + Math.round((work.width - width) / 2),
    y: work.y + Math.round((work.height - height) / 2),
    width, height,
  };
  let finished = false;
  let shown = false;
  let windowReady = false;
  let pageReady = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let poll: ReturnType<typeof setInterval> | undefined;
  const finish = () => {
    if (finished) return;
    finished = true;
    if (timer) clearTimeout(timer);
    if (poll) clearInterval(poll);
    clearTimeout(safety);
    try { splashWin?.close(); } catch { /* già chiusa */ }
    splashWin = null;
    onDone();
  };
  // Gate loading: fine/skip video NON rivela finché il renderer non è
  // pronto; nel frattempo splash in hold (loop + Caricamento) e poll flag.
  const requestFinish = (reason: 'done' | 'skip' | 'fallback') => {
    if (finished) return;
    const check = async (): Promise<boolean> => {
      let appReady: boolean;
      try {
        appReady = !win || win.isDestroyed()
          || await win.webContents.executeJavaScript('window.__oplayAppReady === true') === true;
      } catch { appReady = false; }
      if (shouldRevealSplash({ finishReason: reason, appReady })) { finish(); return true; }
      return false;
    };
    void check().then((revealed) => {
      if (revealed || finished || poll) return;
      void splashWin?.webContents
        .executeJavaScript('window.__oplaySplashHold ? window.__oplaySplashHold() : false')
        .catch(() => {});
      poll = setInterval(() => { void check(); }, 250);
    });
  };
  // Mostra SOLO quando finestra (ready-to-show) e pagina (layout finale +
  // primo frame video caricato, hash #ready) sono pronti, poi avvia il
  // video: il primo frame visibile è già a dimensione piena.
  const maybeShow = () => {
    if (finished || shown || !windowReady || !pageReady || !splashWin) return;
    shown = true;
    splashWin.setBounds(bounds);
    splashWin.show();
    splashWin.focus();
    timer = setTimeout(() => requestFinish('done'), SPLASH_TIMEOUT_MS);
    void splashWin.webContents
      .executeJavaScript('window.__oplaySplashPlay ? window.__oplaySplashPlay() : false')
      .catch(() => requestFinish('fallback'));
  };
  // Tetto anti-blocco: pagina/renderer mai pronti → rivela comunque lo
  // stato reale dell'app, mai splash infinito.
  const safety = setTimeout(finish, SPLASH_READY_TIMEOUT_MS);
  splashWin = new BrowserWindow({
    ...bounds, useContentSize: true,
    frame: false, resizable: false, movable: false,
    alwaysOnTop: true, skipTaskbar: true, backgroundColor: '#090e10',
    title: 'OPLAY', show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  splashWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  splashWin.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) e.preventDefault();
  });
  splashWin.webContents.on('did-navigate-in-page', (_e, url) => {
    try {
      const hash = new URL(url).hash;
      if (isSplashReady(hash)) { pageReady = true; maybeShow(); return; }
      const reason = splashFinishReason(hash);
      if (reason) requestFinish(reason);
    } catch { /* */ }
  });
  splashWin.once('ready-to-show', () => { windowReady = true; maybeShow(); });
  splashWin.on('closed', () => { if (!finished) finish(); });
  void splashWin.loadFile(page).catch(() => requestFinish('fallback'));
  return true;
}

function createWindow(showInitially = true): void {
  win = new BrowserWindow({
    show: showInitially,
    width: 1400,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#0b0b0f',
    title: 'OPLAY',
    icon: app.isPackaged
      ? join(process.resourcesPath, 'icon.png')
      : join(__dirname, '../../resources/icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafe(url);
    return { action: 'deny' };
  });

  // La finestra deve navigare SOLO sulla nostra UI (il path del renderer in
  // produzione, dev-server in sviluppo): un link/redirect qualunque nel
  // renderer non deve poter caricare contenuto remoto nel contesto
  // privilegiato (preload con API IPC) — con file:// generico basterebbe una
  // share UNC (file://host/share = remoto su Windows). Gli esterni li apre
  // il browser di sistema.
  const rendererDir = join(__dirname, '../renderer');
  win.webContents.on('will-navigate', (e, url) => {
    if (allowedNavigation(url, rendererDir, process.env.ELECTRON_RENDERER_URL)) return;
    e.preventDefault();
    openExternalSafe(url);
  });

  // La X non esce: riduce in tray. Il server remoto resta vivo — il telefono
  // continua a funzionare anche con la finestra chiusa (stesso modello di
  // Spotify/Discord). Uscita vera solo da tray → "Esci" o da masterizzazione.
  win.on('close', (e) => {
    if (!win || quitting) return;
    if (isBurning()) {
      const r = dialog.showMessageBoxSync(win, {
        type: 'warning',
        buttons: ['Annulla', 'Chiudi comunque'],
        defaultId: 0, cancelId: 0,
        title: 'Masterizzazione in corso',
        message: 'Una masterizzazione è in corso.',
        detail: 'Chiudendo ora il disco potrebbe risultare incompleto o inutilizzabile.',
      });
      if (r === 0) { e.preventDefault(); return; }
      quitting = true; app.quit(); return;
    }
    e.preventDefault();
    win.hide(); // resta in tray: il server del telefono non muore mai per una X
  });

  win.on('closed', () => { win = null; });

  if (process.env.OPLAY_DEVTOOLS === '1' || process.env.MASTERHYPE_DEVTOOLS === '1') {
    win.webContents.openDevTools({ mode: 'detach' });
  }

  // Debug globals del renderer (__app & co.) solo con flag esplicito:
  // audit CDP (--remote-debugging-port) o OPLAY_DEVTOOLS=1 → ?mh-debug=1.
  // Nell'app installata normale non sono esposti (Fase 2.2).
  const debugGlobals = process.argv.some((a) => a.startsWith('--remote-debugging-port'))
    || process.env.OPLAY_DEVTOOLS === '1' || process.env.MASTERHYPE_DEVTOOLS === '1';
  if (process.env.ELECTRON_RENDERER_URL) {
    const url = new URL(process.env.ELECTRON_RENDERER_URL);
    if (debugGlobals) url.searchParams.set('mh-debug', '1');
    win.loadURL(url.toString());
  } else {
    win.loadFile(join(rendererDir, 'index.html'), debugGlobals ? { query: { 'mh-debug': '1' } } : undefined);
  }
}

// Completa la migrazione della cartella musica decisa in initSettings: la
// cartella è GIÀ stata rinominata (là) — qui si riscrivono i file_path nel DB
// dentro una transazione. Se il rewrite fallisce si ripristina tutto: cartella
// rinominata all'indietro + settings riportate al vecchio percorso. Mai
// lasciare DB e filesystem disallineati.
function runLibraryPathMigration(): void {
  const mig = consumeLibRewrite();
  if (!mig) return;
  try {
    const db = getDb();
    const rows = db.prepare('SELECT id, file_path FROM tracks').all() as { id: number; file_path: string }[];
    const upd = db.prepare('UPDATE tracks SET file_path = ? WHERE id = ?');
    db.exec('BEGIN');
    try {
      let n = 0;
      for (const r of rows) {
        const rw = rewritePathUnder(r.file_path, mig.from, mig.to);
        if (rw) { upd.run(rw, r.id); n++; }
      }
      db.exec('COMMIT');
      console.log(`[oplay] cartella musica migrata: ${mig.from} → ${mig.to} (${n} path riscritti)`);
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  } catch (e) {
    // Rewrite impossibile: si annulla la rinomina della cartella e si resta
    // sul vecchio percorso — la musica non deve mai risultare sparita.
    try { renameSync(mig.to, mig.from); } catch { /* già mossa parzialmente: meglio non peggiorare */ }
    try { setSettings({ libraryDir: mig.from }); } catch { /* */ }
    console.error('[oplay] migrazione cartella musica annullata:', e);
  }
}

// Riparazione self-healing boot-time del disallineamento cartella musica.
// Caso reale misurato: la migrazione di cartella non era mai scattata perché
// il libraryDir legacy era materializzato in settings.json (qualsiasi salvataggio
// impostazioni nell'era MasterHype congelava il default di allora in chiave
// esplicita) — risultato: 112/112 file esistenti in Musica\OPLAY ma file_path
// nel DB fermi a Musica\MasterHype, e OGNI brano di libreria suonava in
// streaming invece che da disco (banda sprecata, offline rotto, esposizione
// al bot-gating anche per la musica posseduta). Qui: 1) se le impostazioni
// puntano alla cartella legacy ma la musica è nella nuova, corregge il
// puntatore; 2) ogni file_path mancante che esiste col prefisso riscritto
// viene allineato nel DB. Idempotente, mai distruttiva: solo path verificati
// esistenti su disco.
function repairLibraryPaths(): void {
  try {
    const legacyLib = join(musicBaseDir(), 'MasterHype');
    const freshLib = join(musicBaseDir(), 'OPLAY');
    const s = getSettings();
    if (s.libraryDir === legacyLib && legacyLib !== freshLib) {
      const legacyEmpty = !existsSync(legacyLib) || readdirSync(legacyLib).length === 0;
      const freshPopulated = existsSync(freshLib) && readdirSync(freshLib).length > 0;
      if (legacyEmpty && freshPopulated) {
        setSettings({ libraryDir: freshLib });
        console.log(`[oplay] libraryDir riallineata: ${legacyLib} → ${freshLib} (la musica era già lì)`);
      }
    }
    const cur = getSettings().libraryDir;
    if (cur === legacyLib) return; // niente di meglio verso cui riscrivere
    const db = getDb();
    const rows = db.prepare('SELECT id, file_path FROM tracks WHERE file_path IS NOT NULL').all() as { id: number; file_path: string }[];
    const upd = db.prepare('UPDATE tracks SET file_path = ? WHERE id = ?');
    let n = 0;
    for (const r of rows) {
      if (!r.file_path || existsSync(r.file_path)) continue;
      const rw = rewritePathUnder(r.file_path, legacyLib, cur);
      if (rw && rw !== r.file_path && existsSync(rw)) { upd.run(rw, r.id); n++; }
    }
    if (n) console.log(`[oplay] riparati ${n} file_path di libreria → ${cur}`);
  } catch (e) { console.error('[oplay] repairLibraryPaths:', e); }
}

// Stessa eredità del rebrand per le copertine: la rename di userData
// (MasterHype → OPLAY) sposta covers/ ma cover_path nel DB è assoluto e
// restava sul vecchio percorso — misurato: 110/110 copertine morte.
// Idempotente: riscrive solo se il vecchio file manca e il nuovo esiste.
function repairCoverPaths(): void {
  try {
    const userData = app.getPath('userData');
    const legacy = join(dirname(userData), 'MasterHype');
    const db = getDb();
    const rows = db.prepare('SELECT id, cover_path FROM tracks WHERE cover_path IS NOT NULL').all() as { id: number; cover_path: string }[];
    const upd = db.prepare('UPDATE tracks SET cover_path = ? WHERE id = ?');
    let n = 0;
    for (const r of rows) {
      if (existsSync(r.cover_path)) continue;
      const rw = rewritePathUnder(r.cover_path, legacy, userData);
      if (rw && existsSync(rw)) { upd.run(rw, r.id); n++; }
    }
    if (n) console.log(`[oplay] riparati ${n} cover_path di libreria → ${userData}`);
  } catch (e) { console.error('[oplay] repairCoverPaths:', e); }
}

// Evita doppie istanze: la seconda porta in primo piano la prima
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
app.on('second-instance', () => {
  // Rilancio da icona con app in tray = nuova apertura → showcase di nuovo
  // (revealWithShowcase); finestra già visibile = solo focus.
  revealWithShowcase();
});

app.whenReady().then(() => {
  // appId/AUMID resta l'identità tecnica storica (stabile = update in-place);
  // il nome mostrato nelle notifiche viene dal productName/installer.
  app.setAppUserModelId('com.masterhype.app');
  // Ordine: settings PRIMA (decide la migrazione della cartella musica e
  // rinomina la directory), poi il DB, poi il rewrite dei file_path.
  initSettings();
  initDb();
  runLibraryPathMigration();
  repairLibraryPaths();
  repairCoverPaths();
  // Il renderer desktop non richiede permessi web (camera/mic/notifiche/geo/
  // USB): il gate di pairing con scanner QR gira solo sul telefono. Negare
  // tutto — superficie in meno se mai caricasse contenuto non previsto.
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  setNotifier(send);
  // Sender LOCAL-only per le richieste di risoluzione download: l'URL PoToken
  // è IP-bound e vale solo se esce dall'IP del PC — mai broadcast ai remoti.
  setRendererResolveSender((channel, payload) => {
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
  });
  setBurnNotifier(send);
  setHandlersNotifier(send); // broadcast prefs → PC + telefoni vedono i cambi live

  // Tasti multimediali della tastiera funzionano anche con l'app in background
  globalShortcut.register('MediaPlayPause', () => send(IPC.mediaKey, 'toggle'));
  globalShortcut.register('MediaNextTrack', () => send(IPC.mediaKey, 'next'));
  globalShortcut.register('MediaPreviousTrack', () => send(IPC.mediaKey, 'prev'));

  // Il renderer notifica il brano corrente → tooltip e menu del tray.
  // Stesso canale anche dai client remoti (telefono): chi suona aggiorna il tray.
  const onNowPlaying = (s: { title?: string; artist?: string; playing: boolean; remote?: boolean }) => {
    nowPlaying = { title: s.title ?? '', artist: s.artist ?? '', playing: s.playing, remote: !!s.remote };
    rebuildTrayMenu();
  };
  ipcMain.on(IPC.playerState, (_e, s) => onNowPlaying(s));
  setPlayerStateListener(onNowPlaying);

  // media://audio/<id> -> file mp3 (con Range) ; media://cover/<id> -> copertina
  // media://gs/<b64url> -> relay CORS degli stream (googlevideo non manda
  //   Access-Control-Allow-Origin: servirebbe per l'equalizzatore Web Audio,
  //   che silenzia le sorgenti "tainted"; net.fetch qui è lato main = no CORS).
  protocol.handle('media', async (req) => {
    const u = new URL(req.url);
    // ACAO su OGNI risposta: il documento è file:// → media:// è cross-origin
    // e l'equalizzatore carica gli elementi in crossOrigin='anonymous'.
    const cors = (r: Response) => {
      const h = new Headers(r.headers);
      h.set('Access-Control-Allow-Origin', '*');
      return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
    };
    if (u.hostname === 'gs') {
      const target = gsDecode(u.pathname.replace(/^\//, ''));
      if (!target) return new Response('forbidden', { status: 403 });
      return cors(await net.fetch(target, { headers: req.headers }));
    }
    const id = parseInt(u.pathname.replace(/^\//, ''), 10);
    const t = Number.isFinite(id) ? getTrack(id) : undefined;
    if (u.hostname === 'audio' && t?.filePath) return cors(await net.fetch(pathToFileURL(t.filePath).toString(), { headers: req.headers }));
    if (u.hostname === 'cover' && t?.coverPath) return cors(await net.fetch(pathToFileURL(t.coverPath).toString()));
    return new Response('not found', { status: 404 });
  });

  setPairNotifier((info) => send(IPC.pairingUsed, info)); // "telefono collegato" → toast sulla card Impostazioni
  registerRemoteInfoHandler(); // prima di registerIpc: entra nella mappa condivisa
  registerIpc();
  startRemoteServer(); // telefono/tablet sulla stessa rete Wi-Fi
  // Avvio automatico con Windows: il telefono dipende dal server del PC —
  // senza autostart ogni reboot spegne il "cloud" domestico.
  const applyAutostart = () => {
    // Build di sviluppo (electron.exe nudo): mai registrarla all'avvio di Windows
    if (!app.isPackaged) return;
    try { app.setLoginItemSettings({ openAtLogin: getSettings().autostart !== false }); } catch { /* */ }
  };
  applyAutostart();
  // Sospensione del PC: socket HTTP e discovery UDP non sopravvivono al sonno
  // (e l'IP può essere cambiato) → riavvio completo del server remoto; i client
  // SSE morti si chiudono alla prossima write/qui con close(). Con keepAwake
  // attivo (default) questa strada è quasi mai percorsa: è la rete di
  // sicurezza per batteria scarica, sospensione forzata, keepAwake spento.
  powerMonitor.on('resume', () => {
    if (getSettings().remoteEnabled) restartRemoteServer();
  });
  setSettingsChangedHook((p) => {
    if ('remoteEnabled' in p || 'remotePort' in p || 'remoteToken' in p) restartRemoteServer();
    if ('keepAwake' in p) applyKeepAwake(); // toggle keep-awake senza restart del server
    if ('autostart' in p) applyAutostart();
    if ('updateUrl' in p || ('autoUpdateApp' in p && p.autoUpdateApp)) void checkAppUpdate();
    // Scritture interne (cambio profilo, fallback dopo deleteUser, ecc.) non
    // passano dall'handler settings:set → broadcast anche da qui; gli echi
    // dell'handler riapplicano lo stesso stato — idempotente.
    send(IPC.settingsEvent, getSettings());
  });
  const showcaseShown = showStartupShowcase(revealMainWindow);
  createWindow(!showcaseShown);
  createTray();
  // Download rimasti in coda all'ultima chiusura/aggiornamento: ripartono
  restoreQueue();
  // Versione APK che il PC serve ai telefoni (card Aggiornamenti)
  setApkInfoProvider(() => {
    const src = findUpdateSource(updateDirs());
    if (!src) return undefined;
    const m = src.manifest as { versionCode: number; versionName?: unknown };
    let size: number | undefined;
    try { size = statSync(src.apkPath).size; } catch { /* */ }
    return { versionCode: m.versionCode, versionName: typeof m.versionName === 'string' ? m.versionName : undefined, size };
  });
  // Auto-aggiornamento dell'EXE dal feed configurato. Il flag quitting va
  // alzato prima di quitAndInstall: la X/close è intercettata dal tray.
  let updPhase = '';
  initAppUpdate((ch, p) => {
    send(ch, p);
    const ph = (p as { phase?: string })?.phase ?? '';
    if (ph !== updPhase) { updPhase = ph; rebuildTrayMenu(); } // voce "Riavvia e aggiorna"
  }, () => { quitting = true; });
  // yt-dlp si auto-aggiorna in background (YouTube cambia spesso; max 1 check/giorno)
  setTimeout(() => { void maybeUpdateYtDlp(); }, 8000);
  // ffmpeg è fuori dall'installer dal 0.7.8: prefetch in background al boot —
  // di norma pronto molto prima del primo download/masterizzazione. Gli update
  // da versioni pre-0.7.8 perdono il bundled: questo li re-instrada invisibilmente.
  setTimeout(() => { prefetchFfmpegTools(); }, 6000);
  // Backfill generi libreria (iTunes/MusicBrainz — cache-hit quasi sempre):
  // ripara il buco storico dei track senza genere che svuotava statistiche
  // e tagging stazioni. Dopo il boot, mai nel percorso critico.
  setTimeout(() => { void import('./services/library').then((m) => m.backfillTrackGenres()); }, 20000);

  app.on('activate', () => {
    if (!win || win.isDestroyed()) createWindow();
    else revealWithShowcase();
  });
});

app.on('will-quit', () => globalShortcut.unregisterAll());

// Tray-resident: chiudere le finestre NON esce (il server del telefono resta
// su). L'uscita vera passa da tray → "Esci" o dall'installazione di un update.
app.on('window-all-closed', () => { /* resta nel tray */ });
}
