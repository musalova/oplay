# OPLAY — Hardening e passaggi storici — vincoli tuttora validi

> Parte delle note per agenti: indice in [`AGENTS.md`](../../AGENTS.md).
> Contenuto spostato verbatim da AGENTS.md nella riorganizzazione Fase 2.4
> (dicembre 2026): questa è la fonte unica per gli invarianti di quest'area.

## Hardening pass (ottobre 2026) — vincoli da non regredire


- **webPreferences**: `will-navigate` in index.ts blocca la navigazione
  interna verso URL esterni (li apre nel browser di sistema) — il renderer
  resta solo su file:///dev-server. `setPermissionRequestHandler` nega
  TUTTE le permission web sul desktop (il QR scanner vive solo sul telefono).
- **Header server remoto**: `X-Content-Type-Options: nosniff` +
  `X-Frame-Options: SAMEORIGIN` su ogni risposta (anti MIME-sniffing e
  anti-clickjacking — la pagina di pairing non deve essere ingabbiabile).
- **CSP index.html**: include `object-src 'none'; base-uri 'self';
  form-action 'none'` — po.html resta same-origin. MAI `frame-ancestors`
  nel `<meta>`: Chromium lo ignora e logga un errore a ogni avvio (l'anti-
  iframe è l'header X-Frame-Options del server remoto).
- **Failover SW proxy**: dopo un cambio di `conf.base` in probeRemoteHealth
  chiamare SEMPRE `swAnnounce()` — senza, /__pc/* resta puntato al base
  morto (media rotti fino al re-pairing).
- **importLocalFile**: "dentro la libreria" = confronto di directory
  normalizzata con separatore, MAI startsWith nudo (falso positivo su
  directory sorelle "MasterHypeExtra").
- **package.json**: solo `electron-updater` + `youtubei.js` in
  `dependencies` (importati dal main, externalizzati da electron-vite);
  tutte le dep del renderer sono `devDependencies` (bundled da vite) —
  un dep spostato in `dependencies` gonfia l'asar senza motivo.
- Root repo: screenshot in `docs/screenshots/`, LICENSE MIT presente,
  `engines.node >= 22.5` (node:sqlite).

## Secondo passaggio (ottobre 2026) — vincoli da non regredire


- **Renderer minificato** (`minify: 'esbuild'` in electron.vite.config.ts):
  electron-vite lo spegne di default, ma questo bundle va anche ai telefoni
  (Wi-Fi + APK). JS totale 3.5MB → 1.7MB, entry 758KB → 290KB. youtubei.js usa
  `constructor.name` solo nei messaggi d'errore: minificazione sicura. Verifica
  dopo ogni cambio di build: `audit-appearance.mjs` + `audit-loading.mjs`.
- **Shuffle a sacchetto** (`src/renderer/src/shuffle.ts`, puro + test): ogni
  brano esce una volta per giro; giro finito → repeat 'all' ne apre un altro,
  altrimenti fine coda (radio o stop). `pickNextIndex` nello store è l'UNICA
  scelta del brano successivo — la usano `store.next` E il crossfade di
  PlayerBar (mai più due random diversi). `onEnded` delega a `next()` dopo
  repeat-one/sleep. Il giro si azzera a ogni NUOVA coda (`newQueueContext`:
  play da altra lista, stazione, radio, ripristino coda).
- **"Indietro" unico** in `store.prev`: >3s ricomincia il brano (via evento
  `mh-media-seek`, gestito da PlayerBar), in shuffle risale `playHist`
  (ordine reale di ascolto). Bottone, tasti media, Ctrl+←, lockscreen e
  notifica Android passano TUTTI da lì. La posizione arriva da
  `notePlaybackPos` (variabile di modulo, non stato zustand: niente re-render).
- **Media Session web**: `seekto/seekbackward/seekforward/stop` +
  `setPositionState` (dentro `pushMs`) — timeline e scrub nell'overlay
  multimediale di Windows e nei controlli del browser.
- **Scritture atomiche** (`src/main/fsAtomic.ts`): settings.json, coda
  download, attese playlist → tmp + fsync + rename. settings.json ha la copia
  `.bak` dell'ultimo avvio riuscito: un file troncato da un blackout ripiega
  lì invece di azzerare cartella libreria/chiavi/codice del PC.
  **Segreti a riposo** (Fase 1.6): i `SECRET_SETTINGS` in settings.json/.bak
  sono cifrati con Electron `safeStorage` (DPAPI su Windows), formato campo
  `enc:v1:<base64>`; in memoria restano in chiaro. Migrazione automatica al
  primo boot (principale E .bak riscritti cifrati). Fallback dichiarato:
  cifratura non disponibile/basic_text → chiaro come prima. Copiare
  settings.json su altro PC/utente NON migra i segreti (decifratura fallita
  → segreto vuoto, token rigenerato). Downgrade a versioni pre-Fase1:
  leggerebbero `enc:v1:…` come valore letterale.
- **Server remoto**: codice admin confrontato con `timingSafeEqual` sugli
  sha256; `/pair` (unica route anonima) legge al massimo 4KB e non minta
  device se il client è sparito; upload omonimi in parallelo → 409.
- **Import locale**: un file già importato (anche nel cestino) non viene
  ricopiato né riconta l'evento 'download' (prima: copia orfana + gusti
  gonfiati a ogni re-drop). `localVideoId(path)` in library.ts.
- **Downloader**: tetto di 200 job finiti in memoria (tray-resident per
  settimane).
- **Android**: `allowBackup="false"` (il backup cloud clonava il device token)
  e `PlaybackService exported="false"` (qualsiasi app poteva avviarlo con
  extras arbitrari). Notifica/tasti media funzionano lo stesso: PendingIntent
  dell'app + MediaSession.Callback.
- **Lint**: `npm run lint` (ESLint 10 flat config, `eslint.config.mjs`) in CI
  insieme a typecheck/test/build e a `npm audit --omit=dev` (prod a 0 vuln).
  `npm run check` = tsc + eslint + vitest. rules-of-hooks è errore;
  exhaustive-deps warning con disable inline motivati.
- **CI**: `permissions: contents: read`, `concurrency` cancel-in-progress,
  timeout 30min. Dependabot settimanale raggruppato (major a mano).

## Passaggio segnali telefono-first (novembre 2026) — vincoli da non regredire


Il telefono è il dispositivo di ascolto primario, il PC la stazione di
masterizzazione: i due si incontrano raramente. Tutti i fix sotto servono a
far sì che i segnali del telefono sopravvivano intatti a settimane di
distacco. Regressione coperta da tests/taste-parity/taste-fold/local-data.

- **Timestamp end-to-end**: ogni play/skip/listen nasce con il suo `ts` vero
  sul telefono e lo CONSERVA attraverso coda → drain → `/api/call` → handler →
  `engine.recordListen`/`library.recordEvent`. Il server SANITIZZA il ts
  (clamp [now−400gg, now]) ma non lo ignora mai: `enrichEvent` calcola
  hour/dow/co-occorrenze dal ts dell'evento, non dal momento del drain.
  Senza questo la raffica del drain falsava il contesto orario (tutto
  all'ora della riconnessione) e creava co-occorrenze spurie tra sessioni
  distanti. MAI reintrodurre destructuring che scarta `ts` nel drain.
- **Annullamento play→skip** (`annulPlaysForSkips` in shared/taste.ts,
  `annulPairedPlay` in library.ts, finestra base `SKIP_ANNUL_WINDOW_MS = 300s`
  estesa a `max(300s, playedS+30s)` dal `playedS` che lo skip porta con sé):
  lo skip cancella il play più recente della stessa traccia nella finestra —
  altrimenti il saldo +1/−1 è zero e lo skip non è un segnale. La finestra
  adattiva copre anche gli skip a metà di brani lunghi (>10min, prima fuori
  portata); il candidato è SEMPRE il play più recente, quindi play completati
  più vecchi non vengono mai toccati. La compensazione sul profilo è quella
  DECADUTA al ts del play (`-decayedWeight(signalWeight('play'), row.ts)`:
  la coppia si annulla esattamente, niente sconto extra su play datati), il
  `play_count` del file viene revertito (le "più ascoltate" non contano gli
  skip) e le co-occorrenze mediate dal play cancellato sono decrementate
  (coppia col predecessore e col successore nella sessione — niente forza
  fantasma sull'artista saltato). Idempotente: il secondo skip non trova il
  play → niente doppia compensazione.
- **Skip rilevato nel flush centralizzato** (PlayerBar.flushListen): lo skip
  si registra quando il brano viene abbandonato prima del 50% (ratio
  played/dur, fallback played<30s se durata ignota) per TUTTI i percorsi —
  bottone, tasti media, scorciatoie, autoplay — non solo il click sul bottone.
  Le cascate di errore (`errOrSkip` per stream morti) NON sono skip: flag
  `autoSkip` le esclude. Il buco 30s−25% (nessun segnale né skip né listen)
  è chiuso per costruzione.
- **Copie telefono → PC** (`src/renderer/src/phoneCopySync.ts` +
  `importPhoneCopy` in downloader.ts): al resync e dopo ogni download sul
  telefono, i blob IndexedDB dei brani phone-only (id<0, videoId noto, non
  già sul PC) salgono via `/api/upload?vid=<videoId>` — dedup per videoId,
  mai doppioni. Dopo l'upload `phoneMigrateId` mappa l'id sintetico negativo
  sull'id reale di libreria: il brano diventa masterizzabile. Solo LAN
  (mai via Tailscale/4G: la banda mobile costa e il CD è comunque a casa).
  **Capability negotiation**: `/api/info` espone `caps.phoneCopyUpload`; il
  telefono nuovo con PC pre-update NON carica (il vecchio server ignorerebbe
  `?vid` e importerebbe copie anonime doppione). `learnCaps`/`serverHasCap`
  in renderer/remote.ts.
- **Salva playlist del CD Builder** (`saveCdPlaylist`): la playlist è sul PC e
  accetta solo id SQLite reali. Prima si risolve per videoId una copia
  phone-only già sincronizzata; righe `phoneOnly`/id≤0 non sincronizzate si
  scartano, mai `addRef` "sperato". Ogni add è isolata: una FK fallita non
  abortisce i brani restanti e il toast riporta added/failed/skipped.
  Regressione in `tests/cd-playlist-save.test.ts`.
- **Evento 'download' anche per i download sul telefono** (store.downloadToPhone):
  scaricare 200 brani sul telefono è il segnale positivo più forte che esista
  (peso 2.5) — prima valeva zero nel profilo. La union dei tipi evento include
  'download' in handlers/library/preload/pendingSync/store.recordRemote.
- **Refresh cache gusti al resync** (App.tsx): dopo un drain che ha inviato
  segnali, taste/affinity/negatives si rileggono dal PC — altrimenti la vista
  gusti locale REGREDIVA allo snapshot pre-drain non appena le code si
  svuotavano (mergeTaste = cache + pending).
- **Cap code con eviction per valore** (pendingSync.capEvents): oltre CAP la
  coda eventi butta prima i `play` (segnale più debole e ridondante), poi i
  `partial`; like/skip/listen-complete/download sopravvivono il più a lungo
  possibile. Mai più evaporazione FIFO indiscriminata dei segnali forti.
- **ytCall ripiega sul diretto anche per errore APPLICATIVO del PC** (non solo
  PC morto): PC vivo con internet morto/YouTube che blocca il suo IP non deve
  più uccidere ricerca/upNext/charts/lyrics sul telefono con il suo 4G
  funzionante — stessa policy che ytCallStream ha sempre avuto. La ricerca è
  l'unica eccezione storicamente rimasta, ora allineata.
- **Motore gusti offline in parità temporale e di genere** (localData.
  foldTasteSignals + collectGenreSignals): i segnali locali si replayano con
  la semantica ESATTA di bumpTaste — decadimento half-life 45/90gg ancorato
  al ts reale del gesto, mai somma grezza. I generi crescono per SPILLOVER
  (TAG_SPILL 0.35 del segnale artista → genere noto), non per conteggio del
  catalogo. La conoscenza artista→genere (spillGenres) è la STESSA cache
  `mh-itunes-genres` del gate: UNICA copia in memoria write-through con
  merge-on-write — mai due mappe parallele (si cancellavano a vicenda).
- **Stazione per-te offline**: tasteOrder (peso artista × boost contestuale
  ×1+0.6·ctx, affinità brano decaduta) + interleaveExplore con co-ascolti
  locali ogni ~4 posizioni — mai più shuffle cieco.

## Passaggio telefono-device-principale (dicembre 2026) — vincoli da non regredire


- **Artisti placeholder MAI nel profilo gusti (invariante, dicembre 2026)**:
  'Sconosciuto' (fallback ytparse su upload senza artista), 'Importato' (file
  locali senza tag), 'Unknown Artist', 'Various Artists'… NON sono entità
  reali. Il motore li escludeva già dai suggerimenti come candidati ma
  continuava a IMPARARLI: peso gigante in cima ad "Artisti che ami" (nel DB
  reale 'sconosciuto' era 7° con 121 punti) + co-occorrenze fantasma.
  `isPlaceholderArtist`/`PLACEHOLDER_ARTISTS` in shared/taste.ts è l'UNICA
  lista — filtra in applyArtistSignal+recordListen+enrichEvent cooc (PC) e
  pushTaste+collectArtistSignals+cooc compattati (telefono): l'EVENTO resta
  storia d'ascolto (statistiche), il gusto e le coppie no. Migrazione DB
  passo 3 = bonifica delle righe taste_profile/artist_cooc esistenti (gli
  eventi NON si toccano); localAgg si auto-bonifica in lettura (loadAgg).
  Test: engine.test.ts, local-agg.test.ts, taste-parity.test.ts.
- **Vetrina Home: memoria anti-ripetizione SLOT-AWARE (invariante)**:
  `mh-hero-last` salva `{slot, vid}` via writeHeroMemory e l'esclusione vale
  solo da una finestra all'altra (readHeroMemory torna undefined dentro lo
  stesso slot). Mai salvare il vid nudo riletto a ogni render: il brano in
  vetrina si auto-escludeva, il pick rimbalzava sul candidato accanto e
  viceversa — copertina che alterna due brani a ogni re-render. Regressione
  in tests/hero-pick.test.ts.
- **localAgg.ts — memoria compattata permanente**: in modalità senza PC le
  code pendingSync non drenano MAI e i cap (1500 eventi/800 listen) bastano
  per 3-8 settimane di uso intenso: l'eviction cancellava la storia più
  vecchia nel nulla. Ora gli espulsi si COMPATTANO in `mh-local-agg:u<id>`
  (pesi gusto artista/genere, saldi affinità, conteggi skip/play, contesto
  orario, co-ascolti) con matematica ESATTA: il fold gusto è una macchina a
  stati (w,t) — compattare una fetta e riprendere dopo = fold unico; affinità
  idem (half-life unica 40gg); negativi con la macchina a stati decaduta
  (negCountStep/negCountAt, half-life 90gg — compattare non congela i
  conteggi: il perdono temporale funziona anche dentro l'aggregato);
  ctx/cooc con decadimento continuo (60/120gg, approssimazione documentata
  della finestra PC).
  **Nessun doppio conteggio per costruzione**: ogni evento sta in UN solo
  posto — coda (drena al PC), aggregato (espulso: il PC non lo vedrà mai) o
  PC (drenato). L'aggregato migra `:u1→:u<id>` al pairing come le altre
  chiavi namespacizzate. I read path di localData (localTaste/mergeTaste/
  localAffinity/localSkipKeys/localContextBoosts/localCooc) lo fondono
  sempre: MAI leggerli senza — in standalone puro è l'unica storia lunga.
- **Isteresi di eviction** (`EVICT_SLACK=200` in pendingSync): si compatta
  una fetta intera superando CAP+SLACK, non 1-2 voci a play — la riscrittura
  dell'aggregato resta rara. L'eviction per valore (play sacrificati prima)
  resta: per l'utente accoppiato i segnali forti devono restare in coda fino
  al drain del PC; per lo standalone cambia solo l'ordine di compattazione.
- **tasteReset azzera ANCHE l'aggregato** (clearLocalAgg, sia quando la op
  viene accodata sia quando il reset riesce online in Settings.tsx): resetAt
  blinda le compattazioni successive — un segnale pre-reset non risorge mai.
- **mh-aff-cache ora decade** dall'ancora `at` (half-life 40gg): prima i
  saldi cachati restavano congelati nel tempo — divergenza risolta, non
  reintrodurla.
- **Onboarding standalone**: le proposte da classifiche dirette YouTube
  passano per junkTrack (i canali-compilation non sono seed validi) — il PC
  ha il filtro curato/iTunes, il telefono no, ma il filtro è condiviso.
  Il filtro anti-compilation è a strati: parole-tema singole ("jazz",
  "chill", "tv", "gym"…) NON bastano; suffissi solo come parola finale
  separata + whitelist artisti veri; artista verificato da catalogo o peso
  positivo nel profilo (artista/brano) non è mai spam. La durata >13min è
  solo un indizio da combinare con titolo/artista generici, non un veto.
- Test: `tests/local-agg.test.ts` — esattezza del fold incrementale,
  sopravvivenza di gusti/negativi/affinità al cap, wipe su reset, annullamento
  play→skip dentro la compattazione.
