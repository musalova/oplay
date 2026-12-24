# OPLAY

*A self-hosted home music system — an Electron PC app that is the server of the house, plus Android and iPhone clients that keep listening away from the desk.*

OPLAY è un sistema musicale domestico auto-ospitato: il PC (Electron) è il server di casa — libreria, download, gusti, masterizzatore CD — e il telefono ci si accoppia via QR. Android funziona anche a PC spento o fuori casa: ricerca diretta su YouTube, streaming, download sul dispositivo, playlist e gusti ricostruiti in locale e risincronizzati al ritorno. iPhone/iPad usano la web app gratuita installabile da Safari, con pairing al PC oppure in modalità senza PC tramite relay cloud.

## Funzionalità

- **Libreria YouTube Music** con download in MP3, copertine, testi, loudness
- **Motore gusti v2**: completamenti d'ascolto, skip/hide, co-occorrenze artisti, contesto orario → stazioni, radio artista/genere, autoplaylist, assistente conversazionale
- **Telefono senza PC** (Android): ricerca/stream/download diretti (Innertube + PoToken), cache locale, code offline con drain al reconnect (conflitti playlist risolti: resurrezione + reorder convergente, `tasteReset` a confine temporale)
- **iPhone/iPad gratis**: web app Safari installabile «Aggiungi a schermata Home» — niente account Apple Developer, Mac o sideloading; funziona pairata al PC oppure senza PC tramite relay cloud Cloudflare (cookie-ponte per conservare pairing/scelta nell’icona)
- **Sicurezza**: token per-device legati a un profilo (SHA-256 nel DB), QR monouso ~5min, revoca singola/globale, proxy service-worker `/__pc/*` per tenere i token fuori dalle URL
- **Aggiornamenti automatici**: EXE via `electron-updater` da GitHub Releases (`latest.yml` + sha512 + blockmap differenziale), APK via `app-update.json` (sha256, `minSupportedCode`) dallo stesso feed o dal PC in LAN
- **Masterizzazione CD**: audio CD con CD-Text via SPTI/DAO, data CD, cascata DAO→TAO, pre-flight anti-coaster
- **MediaSession nativa Android**: foreground service, lockscreen/Bluetooth/tasti hardware, ripresa dopo render-process death

## Architettura

```
src/main/       Electron main — db (node:sqlite), remote.ts (HTTP :48484),
                handlers.ts (mappa IPC↔HTTP), services/ (ytmusic, downloader,
                recommend, engine gusti, burner)
src/renderer/   React + Tailwind v4 + zustand — gira sia in Electron sia
                nella WebView Capacitor del telefono (stesso codice)
src/shared/     tipi + contratti IPC (types.ts = fonte di verità)
android/        Capacitor 7 + plugin nativi app-locali (MediaSession,
                PlaybackService, AppUpdate, Discovery, Files)
public/sw.js    service worker: proxy /__pc/* col token in header, serve
                /__phone/<id> con Range per i download sul telefono
tests/          vitest (parser, gusti, sync offline, auth remota, …)
```

Il PC espone HTTP su `0.0.0.0:48484` **in chiaro per scelta** (LAN domestica): la confidenzialità vera fuori casa è affidata a Tailscale. Le mitigazioni deliberate sono token per-device revocabili, codice QR monouso e nessun token nelle URL.

## Scaricare e condividere OPLAY

La pagina pubblica di download è **`https://oplay-relay.oplay-music.workers.dev/download`**: riconosce il dispositivo di chi la apre e offre il bottone giusto — APK Android, web app per iPhone/iPad/browser, installer Windows (sempre l'ultima versione, i link non scadono). La **guida illustrata passo-passo** è su `…/guida`. Chi usa già l'app trova tutto in **Impostazioni → Condividi OPLAY**, con QR e link da copiare o condividere.

## In auto

**Android**: con l'app installata, OPLAY appare in **Android Auto** — sfogli stazioni, preferiti e playlist dallo schermo dell'auto, la **ricerca vocale** fa partire la musica a comando e i tasti al volante funzionano. **iPhone**: via Bluetooth audio, controlli al volante e copertine sul display funzionano subito (CarPlay è riservato da Apple alle app con account Developer a pagamento — non è un limite aggirabile gratuitamente). Dettagli nella [guida illustrata](https://oplay-relay.oplay-music.workers.dev/guida#auto).

## Usare OPLAY su iPhone o iPad (gratis)

Non serve un Mac, Xcode né un account Apple Developer. Ci sono due percorsi.

### Senza PC, tramite relay cloud

Il relay del progetto è pubblicato su Cloudflare (dettagli tecnici in `cloud/relay/README.md`):

1. apri **`https://oplay-relay.oplay-music.workers.dev`** in Safari;
2. scegli **Continua senza PC**;
3. tocca **Condividi → Aggiungi a schermata Home**.

La stessa Worker serve la web app su HTTPS e fa da ponte limitato verso YouTube: ricerca, streaming e download funzionano senza configurazione. I brani scaricati restano in IndexedDB sul telefono e continuano a suonare offline. La scelta «senza PC» passa nella web app installata tramite lo stesso meccanismo di cookie usato per il pairing.

Limiti onesti: il relay è una risorsa centralizzata con quota e rate-limit; lo streaming googlevideo è IP-bound e deve passare dal relay; YouTube può bloccare/rallentare IP datacenter; la riproduzione in background resta soggetta alle politiche Safari. Libreria condivisa, import, gusti completi del PC e masterizzazione CD richiedono comunque il pairing.

### Con il PC di casa

1. sul PC apri **Impostazioni → Telefono → Accoppia telefono**;
2. su iPhone/iPad inquadra il QR con la fotocamera di sistema e apri il link **in Safari**;
3. scegli il profilo in OPLAY;
4. nella stessa pagina già collegata tocca **Condividi → Aggiungi a schermata Home**.

L'ordine è importante: iOS copia il cookie-ponte del pairing nell'icona solo quando crei la web app. Se installi l'icona prima di collegarti, eliminala e ripeti gli ultimi due passaggi dopo il pairing. L'icona si apre a tutto schermo con la UI completa e il profilo corretto.

In HTTP LAN i service worker possono non essere disponibili: in quel caso streaming e API usano il fallback diretto già previsto. Come ogni web app iOS, la riproduzione in background/schermo spento dipende dalle politiche di Safari; l'app usa Media Session e AAC/M4A quando disponibile per restare dentro i limiti Apple.

## Sviluppo

### Prerequisiti

- **Node ≥ 22.5** (la CI usa Node 24) e npm.
- **Windows** per il server desktop completo (masterizzazione CD via IMAPI2,
  binari `resources/bin/`); renderer e test girano ovunque giri Node.
- Solo per l'APK Android: **JDK 21–23** (Capacitor 7 compila con Java 21,
  Gradle 8.11 non gira su Java 24+; `scripts/build-android.mjs` cerca
  `JAVA_HOME`, poi `%USERPROFILE%\jdk-21` e il JBR di Android Studio) e
  **Android SDK** in `%LOCALAPPDATA%\Android\Sdk` (o `ANDROID_HOME`).

```bash
npm ci
npm run dev            # Electron in sviluppo
npm run check          # typecheck + lint + test (lo stesso gate della CI)
npm run lint           # solo ESLint
npm run build          # bundle main+preload+renderer (renderer minificato)
npm run build:android  # APK (release-firmato se presente keystore.properties)
```

### Qualità e verifica

- **CI** (GitHub Actions, Windows, Node 24, actions pinnate a SHA): typecheck
  → typecheck relay cloud → ESLint (0 warning) → vitest con coverage → build
  → `npm audit --omit=dev` (le dipendenze del prodotto restano a 0
  vulnerabilità note); job Android parallelo con JDK 21:
  `assembleRelease` + `lintRelease`.
- **Test**: vitest su logica pura e su server/DB reali (SQLite in-memory, HTTP
  vero su loopback): gusti, sync offline, auth remota, pairing, update, shuffle,
  scritture atomiche, import.
- **Audit UI isolati** (Electron con profilo temporaneo, non toccano l'app
  installata) dopo `npm run build`: `node scripts/audit-appearance.mjs`
  (temi, 5 viewport, movimento ridotto) e `node scripts/audit-loading.mjs`
  (splash, skeleton, errori di chunk con recupero).

### Binari degli strumenti (`resources/bin/`, non in git)

| File | Fonte |
|---|---|
| `yt-dlp.exe` | https://github.com/yt-dlp/yt-dlp/releases |
| `ffmpeg.exe`, `ffprobe.exe` | https://www.gyan.dev/ffmpeg/builds/ (build full) |
| `BurnHelper.exe` | compilato da `tools/BurnHelper.cs`: `csc -target:exe -platform:anycpu -optimize+ -out:resources\bin\BurnHelper.exe tools\BurnHelper.cs` |

### Firma APK (non in git)

`android/keystore.properties` + `android/keystore/masterhype-release.keystore` — senza di essi `build:android` produce una build **debug** con warning.

## Release

```bash
npm run release        # APK (versionCode+1) → EXE con APK embeddato →
                       # release/feed/ → publish su GitHub Releases (serve GH_TOKEN)
node scripts/release.mjs --publish-only   # ripubblica il feed già costruito
```

Gli update out-of-box puntano a `releases/latest/download` di questo repo. `settings.updateUrl` resta un override manuale.

Dopo la release, allinea i tag locali con `git fetch --tags origin`
(procedura completa in `docs/agents/01-git-ci-comandi.md`).

## Troubleshooting

- **Il telefono non vede il PC**: PC acceso con OPLAY avviato (anche in tray)
  e stessa rete Wi-Fi; se sei fuori casa serve Tailscale attivo su entrambi.
  Il pairing QR scade in ~5 minuti: rigeneralo da **Impostazioni → Telefono**.
  Su iPhone l'icona in Home va creata **dopo** il pairing, altrimenti non
  eredita il cookie di collegamento (elimina l'icona e ripeti).
- **A PC spento l'app Android resta limitata**: è atteso per libreria
  condivisa, gusti completi e CD; ricerca/stream/download diretti e copie
  locali funzionano in modalità senza PC. Al rientro del PC le code offline
  si risincronizzano da sole.
- **Build Android: "Serve un JDK 21-23"**: il JDK di default è troppo nuovo
  (24+) o troppo vecchio. Metti Temurin 21 in `%USERPROFILE%\jdk-21` oppure
  imposta `JAVA_HOME` su un JDK 21–23; `build:android` lo trova da solo.
- **Build Android debug invece che release**: mancano
  `android/keystore.properties` + keystore (non in git, vedi sopra): l'APK
  prodotto è debuggable e non è quello da distribuire.
- **Release che fallisce sul publish**: serve un token GitHub con permesso
  Contents in scrittura (`GH_TOKEN` o credenziali Git Credential Manager);
  `release.mjs` prova i candidati in cascata e fallisce rumorosamente se
  nessuno può pubblicare — i manifest di update salgono per ultimi, quindi
  una release a metà non rompe gli aggiornamenti esistenti.
- **Audit CDP / debug globals**: `window.__app` & co. esistono solo col flag
  debug (audit con `--remote-debugging-port`, `OPLAY_DEVTOOLS=1`, query
  `?mh-debug=1` o `localStorage 'mh-debug'='1'`); in produzione normale non
  sono esposti.

Vedi [`AGENTS.md`](AGENTS.md) per l'indice delle note operative e
[`docs/ANALISI.md`](docs/ANALISI.md) per la fotografia architetturale.
