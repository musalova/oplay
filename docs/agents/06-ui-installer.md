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
- Diagnostica riusabile in `scripts/`: `diag-installer.ps1`, `diag-locks.ps1`,
  `inspect-installer.ps1`, `inspect-uninstaller.ps1`, `drive-uninst.ps1`,
  `test-update-running.ps1` (update /S con app running — exit 0 atteso).
