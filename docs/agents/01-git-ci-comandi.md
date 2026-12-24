# OPLAY — Git, CI, comandi e ambiente

> Parte delle note per agenti: indice in [`AGENTS.md`](../../AGENTS.md).
> Contenuto spostato verbatim da AGENTS.md nella riorganizzazione Fase 2.4
> (dicembre 2026): questa è la fonte unica per gli invarianti di quest'area.

## Git / CI


- Repo pubblico `github.com/musalova/oplay` (rinominato da masterhype: i vecchi URL reindirizzano 301, quindi gli update delle installazioni esistenti continuano a funzionare), branch `main`, remote `origin`
  già configurato. Commit con identità `-c user.name=musalova
  -c user.email=musalova@users.noreply.github.com` (nessun user.name globale
  configurato sulla macchina). Push: `git push origin main` usa Git Credential
  Manager (login OAuth di `musalova`, scope `gist, repo, workflow` → può
  pushare anche `.github/workflows/`). git NON legge `GH_TOKEN`: quella PAT
  (scope `public_repo`) serve solo alle API GitHub di `release.mjs` — e anche
  il token OAuth di GCM va bene in sua vece (scope `repo` = Contents:RW), se
  la PAT dedicata è fine-grained senza quel permesso.
  Verifica scope senza stampare il token: `git credential fill` → header
  `X-OAuth-Scopes` di `api.github.com/user`. Nella cascata il 403/404 di un
  candidato è declassato a nota informativa col rimedio (PAT fine-grained →
  Contents: Read and write): errore solo se falliscono TUTTI i token —
  permissions.push su /repos riflette l'UTENTE, non il token, quindi non
  esiste probe read-only affidabile e la prova vera resta il publish.
- NON in git (vedi `.gitignore`): `resources/bin/*.exe` (yt-dlp/ffmpeg/
  ffprobe/BurnHelper — ffmpeg+ffprobe >100MB file, oltre il limite GitHub;
  fonti in README), `android/keystore.properties` + `android/keystore/`
  (PASSWORD DI FIRMA IN CHIARO — esposte, chiunque pubblica APK come noi),
  `release/`, `out/`, `build/apk/`.
- CI: `.github/workflows/ci.yml` (windows-latest, Node 24, actions pinnate a
  SHA): job `test` = `npm ci` → typecheck → typecheck relay cloud
  (`tsconfig.cloud.json`) → lint (0 warning) → vitest con coverage →
  `electron-vite build` → `npm audit --omit=dev`; job parallelo
  `android-compile` (JDK 21 temurin): build + `cap sync` +
  `gradlew :app:assembleRelease :app:lintRelease` (APK unsigned in CI:
  verifica packaging/manifest, non distribuzione).

## Comandi


- `npm run dev` — avvia in sviluppo (rimuove `ELECTRON_RUN_AS_NODE` via `scripts/run.mjs`)
- `npm run build` / `npm run build:win` — build / installer NSIS
- `npm run release` — release completa: APK (versionCode +1) → EXE con l'APK
  dentro → `release/feed/` + **publish su GitHub Releases** (repo
  `musalova/oplay`, release `vX.Y.Z` con i 5 asset del feed; token usati
  in cascata — `GH_TOKEN` (PAT Contents:RW) poi fallback automatico sul token
  OAuth di Git Credential Manager, `GH_REPO` per override; upload asset via curl
  per file >64MB — fetch/undici muore a ~300s su un EXE da 250MB). Il feed pubblico è
  `…/releases/latest/download/` (= `DEFAULT_UPDATE_FEED`, cablato nell'app:
  update out-of-box). `MH_FEED_DIR=<dir>` copia il feed anche altrove (share/mount server)
  **A OGNI bump di versione** aggiungere una voce in `src/shared/whatsnew.json`
  (bullet in italiano SEMPLICE, cosa migliora per l'utente — mai tecnicismi):
  WhatsNewCard li mostra una volta dopo l'update (versione corrente vs
  `mh-seen-version`) e build-android li scrive in `app-update.json` → notes
  (la card di aggiornamento li mostra anche prima di installare)
- `npx tsc --noEmit` — typecheck
- `npx vitest run` — test (TUTTI offline/deterministici: niente fetch reali a
  YouTube/Deezer/iTunes/MusicBrainz nella suite di default — CI compresa)
- `npm run test:live` — test di rete VERI (tests/offline-live): sono gated via
  `describe.skipIf(!MH_LIVE)`, questo script li forza con `MH_LIVE=1`.
  Flaky/rate-limitabili per natura: mai in CI. Regola: ogni test che tocca rete
  esterna va dietro lo stesso gate o deve mockare `fetch`/`sources`/`ytmusic`.
  `node scripts/test-live.mjs <file>` per un solo file.
- `node scripts/make-icon.mjs` — rigenera TUTTE le icone dal logo sorgente `logo/oplay.svg`
  (simbolo OPLAY anello aperto + Play neon: TILE 84,84 lato 1880; ≤32px TIGHT 290,290 lato 1468): `build/icon.ico` multi-size (≤32px crop stretto), `resources/icon.png`, `public/icon-192/512.png` + `apple-touch-icon.png` (180px opaca iOS, + copie in assets APK),
  mipmap Android square/round/`ic_launcher_foreground` (disco sfumato 72%, safe zone 66%),
  splash Android `drawable-*/splash.png` (disco su #0c0a10). `Logo.tsx` e la splash di
  `index.html` usano `./icon-*.png` (path RELATIVI: il desktop carica via file:// —
  `/` assoluto punterebbe alla root del filesystem!) — MAI SVG duplicati del logo
- `node scripts/make-installer-art.mjs` — rigenera le bitmap NSIS `build/installerSidebar.bmp` + `installerHeader.bmp` (logo raster composto via sharp)
- Test UI runtime: lancia `electron out/main/index.js --remote-debugging-port=9222` e usa `scripts/cdp-test.mjs` (helper `ev`/`sleep`/`close`/`enableLogs`/`getLogs` sopra `scripts/cdp.mjs`; porta configurabile con env `OPLAY_CDP_PORT` o arg `--cdp-port=<n>`, default 9222) per valutare JS nel renderer. Libreria CDP unica per audit e test runtime: `scripts/cdp.mjs` (`connectCdp`, `launchElectron`, `launchChrome`, `freePort`, `createChecker`; `ev` lancia su eccezione renderer, `evSoft`/`evOrUndefined` replicano le semantiche storiche degli audit). Niente boilerplate WebSocket né porte CDP fisse negli script: i processi lanciati dagli audit usano porte dinamiche, i target esterni (adb forward, Chrome già aperto) si agganciano con `connectCdp` — guardrail in `tests/audit-manifest.test.ts`
- `npm run test:e2e` — smoke test CDP su tutte le schermate
- `node scripts/audit-responsive.mjs` — audit overflow responsive COMPLETO: serve out/renderer +
  PC finto in-processo (/api/info, /api/call shape minime, SSE /api/events — il telefono è ONLINE
  e riceve dati realistici, stats con badge ±% inclusi). 5 viewport × 13 schermate: 360×740,
  390×844, landscape 740×360, tablet 768, desktop 1366. Per ognuna: elementi oltre il viewport
  (esclusi shelf/hscroll intenzionali), immagini rotte, errori console, screenshot in
  %TEMP%\mh-resp-shots. `audit-stats-view.mjs` = la variante mirata StatsView.
- `npm run build:android` — APK Capacitor **release-firmato** se esiste `android/keystore.properties`
  (altrimenti debug + warning — vedi "Firma APK"), JDK 21+: auto-rileva il JBR di Android Studio; SDK in `%LOCALAPPDATA%\Android\Sdk`
- `npm run test:remote` — e2e del client remoto: serve un Chrome con `--remote-debugging-port=9223` aperto su `http://<ip-pc>:48484/?token=<token>` (porta CDP del Chrome esterno override con env `MH_CDP_PORT`)
- `node scripts/audit-offline-boot.mjs` — test Chrome del boot a PC morto (tempo ready, banner, fail-fast, diretto)
- `node scripts/audit-apk-full.mjs [--install] [--dead-conf]` — verifica APK completa su device USB/emulatore via adb+CDP (boot, modalità autonoma, audio reale, selftest)
- `node scripts/audit-apk-away.mjs` — scenario "fuori casa": PC morto + rete → boot, ricerca diretta, stream/play, download sul telefono, playback offline (aereo) del blob
- `node scripts/audit-apk-remote.mjs [--base … --token …]` / `audit-apk-media.mjs` — audit API via PC reale / servizio media nativo (foreground, tasti hardware, schermo spento)
- `src/renderer/src/selftest.ts` — auto-test in-app (Impostazioni → "Verifica dispositivo"): gira codice VERO (IndexedDB, CapacitorHttp, <audio> canplay) e funziona sul telefono senza adb
- `node scripts/audit-standalone.mjs` — audit CDP modalità senza PC (gate, migrazione :u1)
- `node scripts/audit-parity.mjs` — audit CDP parità completa (playlist offline, drain
  reale con `MH_PC`/`MH_TOKEN` verso un server di test, backup device, schermate senza PC)
- `npm run audit` / `npm run audit:full` — RUNNER UNIFICATO degli audit end-to-end
  (scripts/run-audits.mjs): sequenziale, build fresco automatico se src/ è più
  nuovo di out/, exit code non-zero a fallimento, log per-audit in
  %TEMP%/oplay-audit-logs/. **Pratica pre-release: lanciarlo prima di ogni
  release pubblica** — i test unitari coprono le parti, questi coprono il
  sistema (freeze, riciclo, download sono stati trovati SOLO così). NON in CI:
  YouTube gatea gli IP datacenter di GitHub → falsi rossi → erosione fiducia.
  `--only=id1,id2` per singoli, `--no-build` per saltare la ricompilazione.
  Manifest completo in `scripts/audits-manifest.mjs` (fonte unica di TUTTI
  gli `audit-*.mjs`: categoria core/full/manuale, timeout, motivo per i
  manuali — device adb, PC reale+token, rete/YouTube, screenshot da
  ispezionare, profilo reale, non ancora validati nel runner):
  `node scripts/run-audits.mjs --list` lo stampa; `--only=<id>` esegue anche
  gli audit manuali, con argomenti extra dopo `--` (es.
  `--only=users -- <token>`). Default invariato: core = identity-migration,
  download, ghost-play, stations-v2; `--full` aggiunge stream-lifetime e
  station-recycle. `tests/audit-manifest.test.ts` fallisce se un audit non
  è nel manifest o reintroduce WebSocket/porte fisse propri.
- `node scripts/audit-download.mjs` — audit end-to-end download diretto PoToken (ermetico: libreria in temp dir): completamento, percorso diretto vs fallback yt-dlp, tag/durata/dimensione file
- `node scripts/audit-stations-v2.mjs` — audit motore stazioni v2 su user-data-dir
  ISOLATO (sicuro mentre l'app installata gira): pertinenza gusti, filtri fuzzy, seed ~30%, rec:next

## Vincoli ambiente


- Windows, Node 24, ffmpeg su PATH; NO python/dotnet SDK/rust
- `ELECTRON_RUN_AS_NODE=1` può essere settato dall'IDE → Electron gira come Node: rimuoverlo sempre
- npm ≥11 blocca i postinstall non approvati (allow-scripts): dopo `npm ci` il
  binario Electron può mancare (`node_modules/electron/dist` assente) →
  `node node_modules/electron/install.js`. In CI non serve (electron-vite
  build non lancia il binario); anche electron/esbuild possono risultare
  "not yet covered by allowScripts" — warning benigno finché il dev gira.
- BurnHelper: solo C# 5 (no `=>` membri, no `$""`, no `?.`)
- Spotify API nuove app: `/recommendations`, `/related-artists`, `/audio-features` vietati → similarità via Last.fm/Deezer
- Masterizzazione testabile solo con masterizzatore USB collegato

## Tag delle release — procedura (Fase 2.4)

`scripts/release.mjs` crea la GitHub Release con `tag_name: v<versione>` via
API: il tag nasce sul server, ma in locale i tag si fermano a `v0.5.8` perché
nessuno li ha mai fetchati. Dopo ogni release, allineare i tag locali:

```bash
git fetch --tags origin
git tag --list 'v*' | tail   # deve comparire l'ultima versione rilasciata
```

Se un tag manca anche su GitHub (release creata a mano senza tag), crearlo
annotato sul commit di bump della versione e pusharlo — solo su decisione
esplicita di chi rilascia, mai in automatico da uno script di lavoro:

```bash
git tag -a v0.7.13 <commit-bump> -m "OPLAY 0.7.13"
git push origin v0.7.13
```

Non spostare mai un tag già pushato: se punta al commit sbagliato, si crea la
release successiva, non si riscrive la storia.
