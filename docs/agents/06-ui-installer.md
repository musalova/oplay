# OPLAY — UI, layout, sistema visivo, installer

> Parte delle note per agenti: indice in [`AGENTS.md`](../../AGENTS.md).
> Contenuto spostato verbatim da AGENTS.md nella riorganizzazione Fase 2.4
> (dicembre 2026): questa è la fonte unica per gli invarianti di quest'area.

## Layout responsive — trappola grid (febbraio 2026, NON reintrodurre)


- `grid md:grid-cols-N` SENZA `grid-cols-1` esplicito è un bug su mobile: la colonna
  implicita si dimensiona a max-content e i figli con `truncate` valgono il testo
  INTERO in nowrap nel calcolo → la sezione esce dal viewport di decine di px.
  Regola: ogni `grid` con colonne responsive parte sempre da `grid-cols-1`.
- Righe valore+badge (StatsView totali): `flex-wrap` + `min-w-0` così il badge ±%
  va a capo invece di strabordare. Verifica con `scripts/audit-responsive.mjs`.

**Autoplay web app (invariante, NON regredire)**: i browser rifiutano play() fuori dal gesto utente (NotAllowedError) — la risoluzione stream asincrona (5-10s via relay su 4G) supera la finestra del gesto e il play moriva SILENZIOSAMENTE con la UI "in riproduzione" muta (bug reale: in 4G non suonava mai nulla, in WiFi sì perché la risoluzione era rapida). Rimedio in `audioUnlock.ts`: `primeAudioUnlock()` suona ~60ms di silenzio IN LINEA nel gesto (store.play/toggle) sbloccando gli elementi per la sessione; `resilientPlay()` sostituisce OGNI `play().catch(() => {})` del PlayerBar — su NotAllowedError riprova al primo pointerdown reale. MAI ingoiare NotAllowedError senza recovery. Race nota: il reset del clip muto controlla `a.src === sil` per non uccidere il brano vero se la risoluzione è stata rapida.

## Sistema visivo e verifica grafica


- La sorgente del logo è `logo/oplay.svg`: **OPLAY neon** — anello "O" aperto a destra con triangolo Play arrotondato su disco scuro essenziale, glow a 2 strati + filamento interno nel gradiente sunset teal→arancio, orbe ambientali negli angoli che riprendono il bgfx dell'app. Il design è circolare e centrato nella safe zone (66%) per Android Adaptive Icon, `ic_launcher_monochrome.xml` (themed icon) e `ic_notification.xml` (24dp), oltre che per splash e `Logo.tsx` (border-radius 50%). `make-icon.mjs` e `make-installer-art.mjs` usano questa sorgente (crop TILE 84,84 lato 1880; TIGHT 290,290 lato 1468 per icone ≤32px); i componenti consumano PNG relativi. Sfondo nativo/launcher/splash: `#090e10`. Attenzione: il master usa filtri feGaussianBlur — la rasterizzazione sharp è più lenta (~20s per tutti gli asset), è normale.
- I sei temi classici sono definiti in `src/renderer/src/index.css` (`sunset`, `ocean`, `lime`, `violet`, `gold`, `mono`) e cambiano `--color-accent`/`--color-accent2`. `appearance.ts` contiene ID/nomi e i due colori dei selettori; valori persistiti sconosciuti tornano a `sunset`. I pulsanti su accent chiaro possono usare `--color-ink` quando il bianco non basta.
- `tests/appearance.test.ts`: coerenza swatch↔CSS, fallback, persistenza/live. `node scripts/audit-appearance.mjs` dopo `npm run build`: Electron con profilo temporaneo isolato, server/autostart/update disattivati; verifica sei temi, reload, navigazione a 320/390/768/1365px, movimento ridotto e player; screenshot in `release/visual-audit/` (override con `MH_AUDIT_OUT`). Non usa i dati dell’app installata.
- `node scripts/audit-loading.mjs` dopo `npm run build`: audit CDP isolato degli stati di attesa — boot rallentato oltre 900ms, stage dello splash, skeleton libreria/ricerca/stazione, annullamento/ricerca cancellata, errore chunk con recupero. Screenshot in `release/visual-audit/` (override con `MH_AUDIT_OUT`).
- Altezza navigazione mobile condivisa: `--mobile-nav-height` include `safe-area-inset-bottom`; player e notifiche devono rispettarla. Le transizioni Framer usano `MotionConfig` con preferenza utente/sistema, oltre alla regola CSS per movimento ridotto.
- `npm run build:android -- --local` verifica una build firmata senza bump versione e senza copiare APK/feed nella cartella dell’app installata: output separati `release/design-preview/` e `build/apk-preview/` (ignorati da Git). Sono build di verifica, non una nuova release; non attivano aggiornamenti automatici. Il percorso di release normale resta invariato.
- Installer di anteprima: usare l’API `electron-builder.build` con `publish: 'never'`, output `release/design-preview` e hook `beforePack` che cambia SOLO `extraResources.find(r => r.to === 'apk').from` in `build/apk-preview`. Passare un nuovo array `extraResources` nell’override lo concatena al file YAML: doppie copie concorrenti dei binari causano `EBUSY`. L’override CLI `.extraResources.2.from` invece non supera la validazione dello schema.

## Accessibilità (Fase 2.9) — invarianti, NON regredire

- **Icon-button**: ogni `<button>` con sola icona/simbolo ha `aria-label` italiano
  descrittivo (col contesto dove serve: «Rimuovi *titolo* dalla coda», non «Rimuovi»);
  il `title` resta per il tooltip. Bottoni con testo visibile: niente aria-label
  ridondante, salvo testo ambiguo («+ CD», «Copia» di quale piattaforma). Toggle →
  `aria-pressed`; nav attiva → `aria-current="page"`; segmented/filtri → `aria-pressed`
  (tab veri con `role=tab`/`aria-selected` solo dove c'è un pannello, es. Testo/In coda
  in NowPlaying); trigger di menu/dialog → `aria-haspopup` + `aria-expanded`.
- **Input/select/textarea**: label associata (`<label>` che avvolge o `htmlFor`/`id`)
  o `aria-label` dove il design non ha label visibile. Il placeholder NON è una label.
  Slider (seek, volume, EQ): `aria-label` + `aria-valuetext` in unità umane
  («1:23 di 3:45», «Volume 60%», «+3 decibel»), mai il valore grezzo.
- **Touch target ≥44px** sui controlli principali mobile (player, nav, icon-button
  nelle righe, chiudi dialog, segmented): hit-area via `max-md:min-h-11/min-w-11`
  o pseudo-elemento invisibile (switch Impostazioni), senza allargare il desktop.
  Eccezioni dichiarate: nella mini-bar a 390px prev/next sono 40px larghi e i
  secondari a destra (coda/EQ/cuore, muto solo se attivo) 36px — 44 pieni non ci stanno senza
  schiacciare titolo e controlli primari; l'altezza resta 44 ovunque. La checkbox
  di selezione in TrackRow resta piccola (hover desktop; su mobile è 20px).
- **Dialog/overlay/menu**: focus trap SOLO via hook condiviso
  `src/renderer/src/components/useFocusTrap.ts` — focus iniziale dentro, Tab che
  cicla, Escape chiude, ritorno del focus al trigger; gli overlay annidati si
  impilano (risponde solo quello in cima). Usato da TrackMenu, SleepTimer (+ variante
  NowPlaying), EqPanel, QueuePanel, QrScanner, NowPlaying, foglio «Altro» e popover
  profili (Sidebar), menu playlist bulk (Library). Contenitore con
  `role="dialog" aria-modal="true" aria-label` (menu: `role="menu"`/`menuitem`).
  NON sono modali e non intrappolano: card di sistema (WhatsNew/Update/IosInstallHint),
  ShareCard, ConnectGate (schermata intera, niente dietro), suggerimenti ricerca
  (listbox, il focus resta nell'input).
- **Seek mobile**: la progress-line della mini-bar è `role="slider"` con tastiera
  (frecce ±5s, PgUp/PgDn ±30s, Home/End); la seek precisa è l'input range nativo
  in NowPlaying (frecce di serie). Righe del testo sincronizzato, poster e righe
  coda/playlist sono bottoni veri: tutto ciò che si tocca si raggiunge da tastiera.
- **Focus visibile**: un'unica regola `:focus-visible` globale in `index.css`
  (button/input/select/textarea/a/[tabindex], outline accent) — solo tastiera,
  mai outline sul click. Non aggiungere stili `:focus` locali.
- **Guardrail**: `tests/fase2-accessibilita.test.ts` fallisce se un icon-button
  perde l'aria-label o un input resta senza label. Eccezioni vere vanno nella
  sua ALLOWLIST con motivazione, non si abbassa il test.

## Installer NSIS (build/installer.nsh) — trappole risolte, NON reintrodurle


- **MAI pacchettare node_modules con build intermediates**: `resources\app.asar.unpacked`
  con path >260 char (es. `@capacitor/android\...\*.class`) fa abortire il VECCHIO
  uninstaller in update: `uninstallOldVersion` lo lancia silent → `atomicRMDir` rinomina
  ogni file in `$PLUGINSDIR\old-install` → destinazione >MAX_PATH → `Abort` → exit 2 →
  l'installer riprova 5 volte → dialog "MasterHype non può essere chiuso" in loop
  infinito (messaggio fuorviante: vale per QUALSIASI fallimento, non solo processi).
  `@capacitor/**` è escluso in `files` di electron-builder.yml — mantenerlo.
- `customInit` (in .onInit, PRIMA delle pagine) fa `_mhPrepare $INSTDIR`: taskkill /F
  dell'app (tray-resident: WM_CLOSE non basta) + kill per-path di TUTTO ciò sotto
  INSTDIR (yt-dlp/ffmpeg orfani in resources\bin) + attesa ~15s + pre-delete di
  `app.asar.unpacked` via **robocopy /MIR** (rd/Remove-Item falliscono su path >260).
- `customCheckAppRunning` sostituisce il check electron-builder di default: quello
  originale attende solo ~4s (2 giri) mentre l'albero Electron impiega ~5-6s a morire
  → falso "cannot be closed". La nostra versione kill+attende ~15s, niente dialog.
- `customUnInstallCheck` fa Return senza check d'errore: se il vecchio uninstaller
  esce non-zero l'update prosegue comunque (i file nuovi vengono copiati sopra).
- Diagnostica riusabile in `scripts/` (Fase 2.3, aggiornati a OPLAY con
  auto-detect `Programs\OPLAY` → fallback `Programs\MasterHype` per gli
  update in-place, `-InstallDir` per override): `diag-installer.ps1`
  (processi sotto INSTDIR/contenuto cartella), `diag-locks.ps1` (lock
  esclusivo sui file + test rinomina exe), `inspect-uninstaller.ps1`
  (finestre UI Automation dell'uninstaller appeso, `-ProcessName` per
  l'uninstall manuale). Gli archeologici `drive-uninst.ps1` (temp hardcoded),
  `inspect-installer.ps1` e `test-update-running.ps1` (Setup 0.1.0/MasterHype)
  sono stati eliminati: non erano più eseguibili come-sono.


## Logo trasparente e splash showcase (desktop + telefono/web)

- Logo UI aggiornato trasparente: sorgente `logo/oplay-trasparente.svg`,
  render `src/renderer/public/logo-trasparente.png` usato da `Logo.tsx` e
  splash HTML di boot. Icone launcher/installer/tray restano sul disco scuro
  da `logo/oplay.svg` via `make-icon.mjs`: leggibilità a piccole dimensioni
  e identità APK/installazione invariate.
- Splash video a OGNI avvio, una sola intro per piattaforma: desktop =
  finestra splash Electron da `resources/showcase/` (`splash.html`,
  `oplay-showcase.mp4`, `logo-trasparente.png`) via `extraResources`,
  finestra principale nascosta in preparazione parallela, setting PC
  `startupShowcase` (default on). Telefono/web/iPhone = overlay renderer
  (`bootSplash.ts` + `introShowcase.ts`, no-op se `window.masterhype`):
  video importato `?url` dalla STESSA sorgente `resources/showcase/`
  (Vite lo emette hashato in `assets/`, incluso in APK/web; escluso
  dall'asar desktop in electron-builder per non duplicarlo), autoplay
  muto `playsInline`, portrait = video verticale 9:16
  (`oplay-showcase-verticale.mp4`, cover fullscreen senza bande,
  logo/testo centrali mai tagliati), landscape = 16:9 contain +
  safe-area, rotazione durante l'intro = cambio sorgente riprendendo
  dallo stesso istante, poster/fallback logo, skip
  tap/tasto/bottone Salta, opt-out per-dispositivo
  `mh-startup-showcase` in Impostazioni → Sistema, movimento ridotto =
  solo boot splash statico. Il video È la schermata di caricamento
  iniziale (PC e telefono): l'app si prepara SOTTO (pairing/discovery/
  sync/Home) e il reveal avviene solo a app funzionante (Home
  renderizzata + profilo/settings/libreria settled o tetto 12s in App;
  pairing = ConnectGate) E video completato/skip esplicito
  (`shouldRevealIntro`/`shouldRevealSplash`, flag `__oplayAppReady` per
  il main desktop). Caricamento più lungo del video = loop + stato
  "Caricamento…", skip anticipato non rivela Home a metà; tetto
  anti-blocco 30s. Prima pagina a OGNI apertura = Home, mai restore
  ultima vista (`initialScreen()`, niente `mh-pref-screen`; riapertura
  tray/second-instance dispatcha `oplay:open-home`); unica eccezione
  pairing finché manca collegamento/profilo, nessun deep-link schermata
  esiste. Server remoto: MIME `.mp4` + Range 206 sugli statici
  (iOS esige Content-Range); SW cache-first mp4 solo senza Range.
- Sequenza avvio telefono senza flash (fix 2026-12-25): primo frame
  nativo Android (`drawable*/splash.png`, logo trasparente nuovo centrato
  ~44% lato corto su `#090e10`, niente vecchio disco), boot splash web
  (`index.html`: solo logo centrato `min(44vw,190px)`, nome/barra/stato
  rivelati dopo 1.4s o in errore/movimento ridotto) e poster intro sono
  lo STESSO frame; poster intro mai enorme/sfocato (niente 150vmax,
  niente `video.poster` stirato), sparisce a `.playing`. Il `<video>`
  resta `opacity: 0` finche `.playing` (poster DOM `z-index: 1` sopra):
  prima del primo frame Android WebView dipinge il suo poster di default
  (fondo grigio, anello+triangolo neri stirati a tutto schermo) e senza
  questo si vede quel frame tra boot splash e video. Rotazione =
  rimozione `.playing` finche la nuova sorgente non riparte. Intro avviata
  da entry leggera `src/introBoot.ts` caricata prima di `main.tsx` in
  index.html (grafo senza React), stato condiviso via `bootSplash.ts`.
- Splash desktop primo frame/riapertura (fix 2026-12-25): finestra creata
  già a bounds finali DPI-aware (`screen` workArea, `useContentSize`),
  mostrata solo a `ready-to-show` E hash `#ready` della pagina (layout
  finale + primo frame video + doppio rAF), poi il main avvia il video
  via `__oplaySplashPlay`; poster logo 190px sotto, video opaco solo a
  `.playing`. Niente quarter-size/resize visibile. Video a OGNI apertura:
  primo avvio e riapertura dopo X→tray via icona/second-instance/tray/
  activate (`revealWithShowcase`); finestra già visibile = solo focus;
  alla chiusura mai. Opt-out `startupShowcase`.
