# OPLAY — Architettura e rebrand

> Parte delle note per agenti: indice in [`AGENTS.md`](../../AGENTS.md).
> Contenuto spostato verbatim da AGENTS.md nella riorganizzazione Fase 2.4
> (dicembre 2026): questa è la fonte unica per gli invarianti di quest'area.

## Rebrand OPLAY (da MasterHype) — invarianti, NON regredire


- **Visibile = OPLAY ovunque; interni stabili = masterhype**. Restano volutamente
  masterhype: `com.masterhype.app` (appId electron-builder E applicationId
  Android — cambiarli = chiave uninstall del registro nuova → aggiornamenti NON
  in-place + app Android nuova = utenti perdono dati), chiavi localStorage
  `mh-*`, `window.masterhype` (preload), tipo `MasterHypeApi`. Sono
  invisibili all'utente: NON rinominarli.
- **Migrazione userData** (src/main/index.ts, prima di tutto il resto):
  `%APPDATA%/MasterHype` → `%APPDATA%/OPLAY`. Timing critico: chromium crea
  la target VUOTA durante il bootstrap prima che il codice giri — la migrazione
  fa rmdir della target vuota poi rename. Migra solo se target assente/vuota.
  Verifica e2e: `node scripts/audit-identity-migration.mjs` (usa
  `--user-data-dir` per isolamento + `OPLAY_MUSIC_DIR` env hook in
  settings.ts, SOLO test).
- **Migrazione cartella musica** (src/main/libMigration.ts + settings.ts):
  `Music/MasterHype` → `Music/OPLAY` SOLO per chi non ha mai personalizzato
  il path; riscrive i prefissi `tracks.file_path` nel DB dopo il rename.
  Planner puro testato in tests/identity-migration.test.ts.
  ATTENZIONE (0.7.4, caso reale): il legacy materializzato in settings.json
  (qualsiasi salvataggio impostazioni pre-rebrand scriveva il libraryDir
  effettivo come chiave esplicita) NON è una personalizzazione — il gate
  copre `libraryDir === legacy` e la riparazione boot-time
  `repairLibraryPaths()` (index.ts) riallinea settings+DB quando i file
  esistono già nella cartella nuova (misurato: 112/112 tracce disallineate
  in produzione — la libreria suonava tutta in streaming invece che da
  disco). NON rimuoverla: idempotente, solo path verificati su disco.
  `repairCoverPaths()` fa lo stesso per `tracks.cover_path` dopo la rename di
  userData (misurato: 110/110 copertine disallineate). Ogni NUOVO path
  assoluto salvato nel DB va coperto da entrambe le migrazioni.
- **Protocollo discovery LAN**: i PC nuovi si annunciano `name:'OPLAY'`, ma il
  renderer accetta ENTRAMBI (`isOurServer` in remote.ts: 'OPLAY' || 'MasterHype')
  — i PC vecchi pre-rebrand si annunciano ancora MasterHype. MAI rimuovere il
  doppio controllo finché esistono installazioni vecchie.
- **Firma installer**: `certificateSubjectName: OPLAY` — serve un certificato
  `CN=OPLAY` in `Cert:\CurrentUser\My` (già creato sul PC di build;
  il vecchio CN=MasterHype non viene più trovato). installer.nsh termina
  ANCHE MasterHype.exe e pulisce le vecchie shortcut: MAI rimuovere la parte
  legacy — serve per la transizione delle installazioni esistenti.
- **Navigazione desktop PIATTA** (Sidebar.tsx FLAT_ITEMS): niente gruppi
  espandibili. Secondarie dentro i genitori: Trend → tab Cerca, Download →
  link Libreria, Impostazioni → ingranaggio del chip utente.

## Architettura


- `src/shared/types.ts` — tipi + canali IPC (fonte di verità dei contratti)
- **Rotazione client Innertube (2.3) — valutata e RIMANDATA per disciplina**:
  l'ipotesi era che client diversi (WEB_REMIX/Android) abbiano bucket di
  rate-limit separati, così quando uno è tarpitato gli altri no. Ma la
  risoluzione gentle attacca la causa radice (il burst stesso scatena il
  tarpit) — aggiungere macchinario anti-tarpit speculativo prima di vedere
  se il fix funziona è ingegneria alla cieca. Si rivaluta SOLO se la
  telemetria station-gen-empty/resolve in produzione mostra che le
  generazioni falliscono ancora. Nota tecnica: il client è singleton in
  ytmusic.ts (getClient), youtubei.js 17.x non espone switching per-richiesta
  documentato — servirebbero più istanze Innertube e la validità PoToken
  cross-client è tutta da verificare.
- **Risoluzione gentle vs burst (NON confondere)**: resolveVideoIds ha due
  profili. Burst (default, concorrenza 4): percorsi foreground — l'utente
  aspetta (prima apertura stazione, rigenera esplicito, suggest, radio).
  Gentle (4o argomento true, solo refreshStationInBackground): seriale
  cadenzata ~1 ricerca/2-4s, budget auto-scalato (n*4.2s, cap 6min).
  Motivo — produzione dic 2026: il burst da 30 ricerche in 20s scatena il
  tarpitting YouTube (risposte a 15-18s) che uccide la generazione stessa:
  cache techno ferma al 15/12 per 7+ giorni nonostante 52 aperture schermata
  e refresh ogni 45min, generazioni con `!t.length` silenti. In background
  nessuno aspetta: 2-3 minuti per la prossima scaletta sono gratis.
- **vid_cache warming (manutenzione giornaliera in db.ts)**: gli eventi di
  ascolto portano TUTTI video_id+thumbnail reali — risoluzioni già pagate e
  verificate dall'uso. Il warming le riversa in vid_cache (INSERT OR IGNORE,
  fetched_at = ts del gesto): ~1950 brani/90gg in produzione. Le generazioni
  trovano il materiale familiare già risolto = meno ricerche live.
- **Telemetria generazione**: 'station-gen-empty' segnala ogni generazione
  background a zero brani — prima il fallimento era silenzioso e la cache
  restava stantia senza traccia. Frequenza reale = salute della scoperta.
- **Coda globale generazioni background (bgGenTail in handlers.ts)**: UNA
  alla volta. Ogni gentle è seriale cadenzata, ma N gentle concorrenti si
  SOMMANO verso il profilo di burst (4 stazioni in rigenerazione insieme =
  ~1 ricerca/s — di nuovo il martello). L'attesa in coda è gratis: la cache
  serve nel frattempo.
- **Suggest a ondate adattive (NON tornare al batch unico da 50)**: la shelf
  Home risolve a ondate da 10 con stop appena `limit` giocabili sono in
  banca. Il batch unico da 50 a OGNI avvio era il martello quotidiano —
  misurato in harness a cache fredda: 50 ricerche in ~5s e degrado entro
  ~90s. Nel caso degrado le ondate convergono al comportamento precedente.
  NON gentle-zzare il foreground: la shelf è user-facing, la latenza conta.
- **Verifica gentle end-to-end (scripts/audit-station-gentle.mjs, manuale)**:
  meccanismo confermato su rete vera — completamenti seriali a +2.5/3.6s,
  scaletta prodotta (20 brani) nonostante tarpit a metà generazione grazie
  alle risoluzioni cadenzate già in banca. Trappola di misura: il suggest
  della Home al boot inquina i log — l'audit attende il silenzio prima di
  misurare. Sotto tarpit ATTIVO il breaker blocca le generazioni per design
  (pausa a tempo, 10min): un fallimento del test va letto nel log prima di
  concludere regressione.
- **Meteo YouTube — la gerarchia delle prove**: il degrado ha firme precise
  in ordine crescente di gravità. (1) tarpitting: search che rispondono ma
  a 12-18s (timeout/error in massa nel funnel — artefatto di rate, non di
  codice); (2) BAN IP: HTTP 403 con la pagina "Sorry… automated queries" di
  Google — la prova regina, zero ambiguità: ogni search grezza fallisce,
  novita-te/chart passano perché pre-risolte. Il ban si prende dopo giorni
  di audit intensivi sulla stessa IP e dura ore: un audit rosso in queste
  condizioni non misura NULLA del codice — aspettare e rilanciare, mai
  inseguire il codice per un rosso da ban.
- **Prima misura di produzione (25/12, post-0.7.11/14)**: warming riuscito —
  vid_cache 270→2107 righe (2058 con thumbnail); zero stream-dead dall'update;
  zero station-gen-empty; cache techno rigenerata 34min dopo il publish.
  Uso natalizio leggero (17 ascolti/gg vs 125 picco): il verdetto sulla
  rigenerazione continua attende l'uso pieno, ma nessun segnale negativo.
- **Circuit breaker risoluzioni** (services/resolveHealth.ts): 5 fallimenti
  consecutivi (timeout/errore — un risultato vuoto è comunque una RISPOSTA e
  resetta) → 10min di pausa per i batch di resolveVideoIds. Il martellamento
  alimenta il tarpitting che lo causa: in pausa le generazioni servono la
  cache esistente. Il playback resta sempre libero di tentare (l'utente
  aspetta) — il breaker taglia solo il lavoro non urgente. Test:
  tests/resolve-health.test.ts.
- **Feedback healing obbligatorio**: ogni riparazione stream riporta
  'stream-heal' (healed true/false + latenza + percorso) — senza, la colonna
  healed restava 0 per sempre e l'efficacia del healing era invisibile.
- **Assistente "componi CD" RIMOSSO (fine dicembre 2026)**: feature viva ma
  mai usata dall'utente — potata interamente (schermata, rec:assistant,
  offlineAssistant, promptParse, 5 file di test). I bottoni hero "Componi un
  CD" ora aprono il compositore manuale (cd). VIBE_TAGS sopravvive inline in
  recommend.ts per il tilt delle stazioni generiche. Se serve ripristinarla:
  git history pre-rimozione. Le note whatsnew ≤0.7.x la citano ancora: sono
  storia, non riferimenti rotti.
- `src/shared/taste.ts` — UNICA fonte per normalizzatori (`normText`/`normTag`),
  chiavi brano (`trackKey` esatta / `trackBaseKey` fuzzy), `baseTitleOf`, pesi
  segnali (`signalWeight`), classificazione ascolti (`listenClass`/
  `listenTasteWeight`), decadimento (`decayedWeight`, half-life 45gg pos/90gg
  neg), replay dei segnali (`foldTasteSignals` = semantica esatta di bumpTaste:
  decade-poi-somma, ri-ancora), tabella affinità brano (`AFFINITY_WEIGHT`/
  `affinityOf`, half-life 40gg), annullamento play→skip (`annulPlaysForSkips`,
  finestra `SKIP_ANNUL_WINDOW_MS`) e conteggio negativi decaduto
  (`negUnitWeight`/`negBuried`/`NEG_SKIP_FLOOR`/`NEG_HALF_LIFE_DAYS` +
  macchina a stati `negCountStep`/`negCountAt` per la compattazione).
  Importato da main (engine/library/recommend/
  telemetry) E renderer (localData/offlineRec/store) + ytparse: la parità
  PC↔telefono è strutturale. MAI ricopiare una regex di normalizzazione o una
  costante di peso/decadimento altrove — i test golden in
  `tests/taste-parity.test.ts` + `tests/taste-fold.test.ts` bloccano derive su
  entrambi i lati.
  **Invariante skip→play (NON regredire)**: il renderer registra SEMPRE il
  play alla prova di audio (≥1s suonati) e lo skip in flushListen se il brano
  è abbandonato <50% — senza annullamento il saldo netto di uno
  skip era ZERO e `negativeTracks` (skips>plays) non scattava MAI. Il PC
  cancella il play accoppiato dentro recordEvent (compensando il peso
  DECADUTO al ts del play già applicato a artista/tag/genere, revertando il
  play_count e decrementando le co-occorrenze mediate dal play cancellato —
  sia la coppia col predecessore sia quella col successore); il
  telefono applica `annulPlaysForSkips` al log pendente prima di gusti,
  conteggi negativi e co-ascolti. Uno skip manuale vale −1 NETTO.
  **Finestra adattiva**: lo skip porta `playedS` (secondi suonati) end-to-end
  (flushListen → store.recordRemote meta → coda/drain/live →
  markSkipped/recordRemoteEvent → annulPairedPlay) e la finestra diventa
  `max(300s, playedS+30s)` — gli skip a metà di brani lunghi (>10min)
  annullano il play anche oltre i 300s fissi. L'hide da menu non porta
  playedS (resta la finestra fissa: caso limite accettato, saldo −1 invece
  di −2 solo su tracce >5min). skipGuard (consume-once, 10s) sopprime lo
  skip di abbandono sul brano appena nascosto/dislikato: il gesto vale −2,
  non −3.
  **Invariante timestamp (NON regredire)**: gli eventi/listen/like accodati
  offline portano il `ts` del gesto e il drain lo CONSERVA fino a
  recordEvent/recordListen/likeRemote — prima veniva strippato e tutto si
  ancorava all'ora del drain: contesto orario falsato, co-occorrenze
  avvelenate (tutto nello stesso minuto = stessa sessione), decadimento
  ripartito dal drain. Il `ts` controlla: ora/giorno per i contextBoosts,
  finestra 30min dei co-ascolti, ancora del decadimento, ordering.
  **Stessa invariante sul canale diagnostico** (fieldDiag → issuesReport):
  il ts del gesto viaggia come terzo argomento e telemetry.report lo usa —
  prima TUTTI gli stream-dead di una coda si timbravano al secondo del drain
  e l'analisi dei "burst settimanali" era distorta dal pattern dei reconnect
  (8 eventi nello stesso secondo = artefatto batch, non morte simultanea).
  `localData.trackBaseKey`/`engine.normArtist`/`ytparse.normTxt` sono alias di
  compatibilità verso il condiviso.
  `cleanTitle(title, artist)` è l'UNICO punto di pulizia titoli da upload YT
  ("(Official Video)", "[Lyrics]", " - 4K", prefisso "Artista - "): applicato
  in ytparse.toTrack, library.rowToTrack/remoteLikes/recentlyPlayed e
  recommend.addCand → display, nomi file, tag MP3 e CD-Text ereditano gratis.
  Le chiavi NON la usano (trackKey/baseTitleOf normalizzano da sé).
- `src/main/` — processo main Electron: `db.ts` (node:sqlite — schema fresco nel
  blocco CREATE; **migrazioni ordinate via `PRAGMA user_version`**: un passo
  pubblicato in `MIGRATIONS` non si modifica mai, i fix sono passi nuovi in
  coda; ogni passo idempotente+transazionale. Manutenzione a ogni boot:
  `wal_checkpoint(TRUNCATE)` sempre, pruning 1×/giorno (marcatore
  `prefs 'sys:last-prune'`): `events` tipo play/partial/complete >18 mesi potati
  — NESSUNA eccezione per negativeTracks: il conteggio è decaduto (half-life
  90gg, contributo <0.01 oltre ~598gg ignorato) e a 18 mesi un evento pesa
  ~0.015 contro una soglia di 1.5 — conservarli non cambierebbe alcun esito;
  segnali espliciti (like/skip/hide/download/
  burn/unlike) mai potati = memoria gusti; `artist_cooc`/`usage` potati a 18 mesi
  dallo ts; `devices` con `user_id` NULL e `COALESCE(last_seen,created_at)`
  >30gg potati (pairing abbandonati: l'orfano non resta valido per
  `device:claim` né sporca la lista — un device slegato ma ancora vivo non è
  orfano); VACUUM solo se il pruning ha cancellato righe), `settings.ts`, `ipc.ts`, `services/`
  INVARIANTE firma Windows (misurato sul sistema reale, NON regredire):
  electron-builder senza certificateFile firma self-signed con CN=productName
  — electron-updater SCARTA SILENZIOSAMENTE gli update con publisher diverso
  dal running (caso reale: CN=MasterHype → CN=OPLAY ha rotto il ponte di
  aggiornamento 0.5.x→0.6.x; unica via = reinstallazione manuale una tantum).
  productName "OPLAY" non deve MAI più cambiare, pena lo stesso disastro.
  INVARIANTE verifica firma self-signed (0.7.1+, misurato end-to-end sul feed
  reale, NON regredire): il verifier stock di electron-updater accetta solo
  Get-AuthenticodeSignature Status=Valid — impossibile per un cert self-signed
  che non è nel Trusted Root di nessuna macchina (e non deve esserlo):
  Status è sempre UnknownError(1) → ogni update scaricato (270MB), scartato,
  riscaricato all'infinito; gli update PC non si sono MAI installati da soli.
  ERR_UPDATER_INVALID_SIGNATURE non lascia tracce altrove: senza la telemetria
  aggiunta in appUpdate error→report('update') il disastro è invisibile.
  `verifySelfSigned` (services/selfSignedVerify.ts) è l'override obbligatorio
  in wire(): accetta SOLO status con firma crittograficamente valida
  (Valid/UnknownError/NotTrusted — HashMismatch/NotSigned sempre rifiutati),
  richiede CN ∈ publisherNames e thumbprint ∈ PINNED_SIGNER_THUMBPRINTS.
  La chain validation con self-signed è teatro (chiunque emette "CN=OPLAY"):
  l'ancora vera è sha512 in latest.yml via HTTPS + il pin del thumbprint.
  ROTAZIONE CERT: se il cert CN=OPLAY (Cert:\CurrentUser\My della macchina
  di build, scade 07/12/2031) viene rigenerato, il thumbprint NUOVO va in
  PINNED_SIGNER_THUMBPRINTS nella STESSA release firmata col cert nuovo —
  altrimenti ogni client scarta ogni update. Backup del pfx FUORI dal repo.
  CATCH-22 strutturale: la verifica gira nel codice della versione VECCHIA —
  nessun fix shipped può auto-redimersi: chi è su ≤0.7.0 deve reinstallare
  manualmente UNA volta (in-place, i dati restano), poi tutto funziona.
  INVARIANTE playback telefono in pairing (misurato: yt-dlp a freddo = 2.5-5.5s
  per brano spawnando il processo; risoluzione diretta ~1s): il telefono
  risolve SEMPRE diretto (directPlayStream) anche in pairing LAN, col PC solo
  come fallback di robustezza — gli URL PC sono IP-locked e fuori LAN/IPv6
  diverso /64 non valgono comunque (lock misurato: /64 IPv6, enforced). Il
  prefetch deve scaldare la cache DIRETTA quando isRemote(), non quella del PC.
  INVARIANTE auto-update: app tray-resident 24/7 — l'installazione non può
  aspettare click/uscita (non avvengono mai). maybeAutoInstall scatta a boot
  da autostart (wasOpenedAtLogin, update già scaricato) e in ore quiete (04xx)
  se non si masterizza. NON rimuovere le due finestre.
  INVARIANTI stream/stazioni (fix accoppiamento telefono, non regredire):
  (1) `downloader.streamUrl` valida l'URL (probe ultimo byte) PRIMA di cacharlo
  — i cache-hit sono istantanei e la validazione non si ripaga a ogni play;
  un URL gated non entra mai in cache. playStream NON ri-valida: il caso
  "URL marcisce in cache" (cambio IP WAN) resta coperto da noteStreamDead+heal.
  (2) La deadline stazioni del PC (handlers.ts) deve restare SOTTO il timeout
  del client remoto (24s < 30s): a 38s il fallback prev/empty non arrivava mai
  al telefono, che ripiegava sul motore approssimato offline — scalette fuori
  tema spacciate per quelle del PC. (3) Stations.tsx: l'approssimazione
  offline è SOLO per PC davvero spento (!isOnline); a PC vivo un timeout è
  lentezza → si tiene la cache e si riprova, MAI sostituire il motore.
  STREAMING DESKTOP = DIRECT-FIRST (0.7.4+, NON regredire): anche il renderer
  desktop risolve via directPlayStream (youtubei.js + PoToken/BotGuard in
  po.html) — misurato ~1s vs 2.5-5.5s di yt-dlp e soprattutto URL NON
  bot-gated (il gating YouTube 12/2026 uccideva gli stream a ~1MB o a metà
  brano: "la musica si ferma da sola"; verificato end-to-end: brano intero
  211/213s, zero stalli). Funziona perché file:// → youtubei.googleapis.com
  risponde con CORS permissivo (misurato 200) e l'iframe po.html valuta.
  Regole: (a) su desktop mhFetch va DIRETTO (mai via relay cloud — gli URL
  googlevideo sono IP-bound e devono uscire dall'IP utente per essere
  suonabili dall'<audio>); (b) streamUrl su desktop ritorna l'URL diretto,
  non relay-wrapped; (c) `desktopElectron()` = window.masterhype presente;
  (d) la cascata yt-dlp del PC resta come FALLBACK in playerSrc (e per i
  download) — non rimuoverla; (e) kill-switch operativo
  localStorage 'mh-stream-via-pc'='1' forza la via PC senza release — lo
  usano gli audit CDP per stubbare yt:playStream. Pertinenza heal SEMPRE
  obbligatoria (audiusMatch) sia nel direct che nel server-side: mai suonare
  un video non corrispondente al posto del brano morto — peggio di uno skip.
  Freno anti-cascata (PlayerBar.notePlayFailure): conta solo errori con
  <10s di riproduzione reale (le morti a metà brano non sono guasti di
  pipeline) e la pausa arma UN auto-retry a 45s via percorso loadFailedVid —
  la musica deve tornare da sola, non aspettare l'utente.
- `src/main/services/` — `ytmusic.ts` (youtubei.js), `downloader.ts` (yt-dlp+ffmpeg), `library.ts`,
  `sources.ts` (Deezer/Last.fm/Spotify), `recommend.ts` (scoring stazioni/radio/suggest), `trends.ts`, `burner.ts`.
  **Invariante `taste_profile`**: `weight` è il peso "a `updated_at`" — OGNI
  scrittura (bumpTaste, importBackup) decade prima il peso memorizzato fino a
  ora via `decayedWeight` (shared/taste.ts, UNICA formula: half-life 45gg
  positivi / 90gg negativi) POI somma il delta e ri-ancora `updated_at`. I
  delta di segnali offline datati decadono fino al LORO ts, non al drain.
  `negativeTracks` conta su TITOLO BASE (trackBaseKey) — gli skip di "Song" e
  "Song (Live)" si sommano: una versione alternativa non azzera il contatore.
  **Conteggio DECADUTO (invariante, NON regredire)**: ogni skip/hide/play pesa
  `negUnitWeight(ts)` = 2^(−età/90gg) — sepolto se `sk ≥ NEG_SKIP_FLOOR (1.5)`
  E `sk > pl` (`negBuried`). Perdono nel tempo (i rifiuti vecchi sbiadiscono:
  due skip di un anno fa non tengono più il brano sepolto per sempre) E per
  contro-prova (i play contano quanto gli skip dello stesso periodo). La
  stessa identica regola vale sul telefono (localData.localSkipKeys: cache PC
  + compattato localAgg + coda live) e dentro la compattazione (macchina a
  stati negCountStep/negCountAt: piegare una fetta e riprendere dopo dà il
  fold unico esatto). Prima erano interi all-time: la soglia non perdonava mai.
  Nota: la cache PC `mh-neg-cache` porta le chiavi sepolte allo snapshot — il
  telefono le onora così come sono finché non risincronizza (approssimazione
  accettata: un brano appena perdonato dal PC resta sepolto offline fino al
  prossimo contatto).
  I play offline drenati incrementano `play_count` come quelli locali. Sommare il delta
  al grezzo e resettare il ts resuscita al 100% il peso storico non decaduto —
  bug risolto, NON reintrodurlo (regressione in tests/taste-decay.test.ts).
  Anche exportBackup scrive i pesi decaduti (vista tasteProfile) e l'import
  decade il backup per la sua età (`exportedAt`).
- **Audio non distruttivo**: i download NON cuociono loudnorm/silenceremove nel
  file — `normalizeAudio` misura `input_i` del sorgente e scrive il guadagno nei
  tag `replaygain_track_gain`/`r128_track_gain` + tabella `loudness`; il renderer
  applica il gain a runtime (gainMap in PlayerBar, come per gli stream).
  `trimSilence` è OFF di default (distruttivo: taglia intro voluti; i gap CD li
  gestisce il burning). MAI reintrodurre filtri audio permanenti nel file.
- `src/preload/index.ts` — contextBridge `window.masterhype`
- `src/renderer/` — React + Tailwind v4 + Framer Motion + zustand (`store.ts`;
  chiavi/prefs persistite in `storePersist.ts`, blob track in `trackFetch.ts`)
- `tools/BurnHelper.cs` — C# 5 max! (compilato col csc.exe di sistema .NET 4.0): IMAPI2 audio CD + data CD.
  **Rilevamento disco**: `CurrentMediaStatus` restituisce flag `IMAPI_FORMAT2_DATA_MEDIA_STATE`
  (BLANK=2, OVERWRITE_ONLY=1, APPENDABLE=4, FINAL_SESSION=8, poi DAMAGED/ERASE_REQUIRED/
  WRITE_PROTECTED/FINALIZED/UNSUPPORTED da 0x400 in su). MAI testare `status & 1` come "blank"
  (è OVERWRITE_ONLY: un CD-R vergine=2 risulta non-blank — bug reale). `mediaBlank` =
  BLANK|OVERWRITE_ONLY; `mediaState` esporta lo stato decodificato per la UI.
  mediaType è numerico IMAPI_MEDIA_TYPE (2=CD-R, 3=CD-RW) → mappato a stringa in ListDrives.
  **Pre-flight anti-coaster**: burner.ts misura i settori WAV reali (non i metadati)
  vs `freeSectors` del drive e ri-valida present/blank subito prima di scrivere;
  BurnHelper rifà lo stesso check dentro (TAO: `TotalSectorsOnMedia`; DAO: ultimo
  lead-out da READ DISC INFO bytes 17-19; data: `TotalBlocks` dell'immagine).
  `burn:start` fallisce se anche UN SOLO id non si risolve (mai dischi parziali silenti).
  Il data CD fa pre-flight dei byte REALI (`dataCdImageBytes`: settori 2048 + overhead ISO)
  contro `freeSectors` PRIMA dello staging — BurnHelper resta la verifica finale, non la
  prima scoperta dell'overflow. La stima Audio CD della UI è zero a tracklist vuota:
  lead-in/out entrano solo col primo brano (`audioCdMinutes`).
  Staging CD MP3: nomi `NN - Artista - Titolo.mp3` (ordine preservato, alfabetico
  sull'autoradio), dedup su collisioni di caratteri rimossi, hardlink→copia fallback.
  `pendingCd` (store) è un Set persistito per-utente (`mh-cd-pending:u<id>`, legacy migrata): il drain al boot/reconnect
  completa gli "aggiungi al CD" di download finiti mentre l'app era chiusa;
  **CD-Text via SPTI/DAO** (SAO + SEND CUE SHEET + WRITE(10) subcanali R-W nel lead-in, porting da cdrdao
  GenericMMC.cc/CdTextEncoder.cc). Comandi extra: `dao-probe` (test SPTI), `cdtext-dump` (dump pack per test).
  Motore a cascata: DAO+CD-Text -> DAO audio-only (lead-in/gap generati dal drive) -> IMAPI2 TAO.
  **Cancellazione CD-RW = stessa protezione della scrittura (NON regredire)**: la full erase
  dura 20-40 min → eraseDiscInner chiama burnStart() (powerSaveBlocker) e in finally
  blockerStop()+osNotify con testo erase MAI "masterizzato"; senza il blocco una
  sospensione a meta rovina il disco. Progress REALE via connection point
  DDiscFormat2EraseEvents (elapsed/total secondi → percent+etaS, fase 'erase'):
  EraseMedia blocca il thread STA ma IMAPI pompa i messaggi e gli eventi arrivano;
  se il sink non si aggancia resta il messaggio statico (fallback, niente crash).
  Capacita drive in %LOCALAPPDATA%MasterHypeurn-caps.txt (line-based "id|cap=0|1").
  VERIFICATO FUNZIONANTE su MATSHITA UJ8C0: DAO audio-only masterizza e finalizza (TOC verify ok);
  IMAPI2 TAO e rotto su quel drive/OS (E_IMAPI_DF2TAO_STREAM_NOT_SUPPORTED), CD-Text rifiutato
  (slimline senza subcanali R-W). Sense 02/04/08 = drive in long-write post-cue abortito -> attesa. Ricompilare:
  `csc -target:exe -platform:anycpu -optimize+ -out:resources\bin\BurnHelper.exe tools\BurnHelper.cs`
- `resources/bin/` — yt-dlp.exe, ffmpeg.exe, ffprobe.exe, BurnHelper.exe
  (`services/updater.ts` auto-aggiorna yt-dlp 1×/die in userData/bin:
  verifica l'hash in `SHA2-256SUMS` della release PRIMA di installare —
  download corrotto/CDN manomesso → update saltato, mai exe non verificato)

## Duplicazioni chiuse (Fase 2.2, dicembre 2026) — non ricopiare

- **Nomi file**: unica implementazione `sanitizeFilename` in
  `src/shared/filename.ts` (caratteri illegali/controllo, nomi riservati
  Windows, punti/spazi finali, troncamento per code point + tetto byte
  UTF-8). Usata da downloader, import libreria, burner, upload remoto
  (`safeUploadName`) e copie telefono. Si applica solo a nomi NUOVI: i file
  già in libreria non si rinominano. Non reintrodurre copie locali.
- **Formatter**: `src/shared/format.ts` (`formatDuration` con fallback del
  chiamante, `formatMinutes`, `formatCount`). Niente `fmt` locali nei
  componenti.
- **Export M3U8**: `src/shared/m3u.ts` (`buildM3u` + `m3uFileName`); cambia
  solo il locator (path locale desktop/headless, URL YouTube Music telefono).
- **Riga coda**: unico `components/QueueRow.tsx` con variante
  `panel`/`nowPlaying` che preserva le differenze visive dei due contesti.
- **Debug globals**: `__app`, `__mhApi`, `__mhRemote`, `__selftest`,
  `__ytDbg`, `__mhFetchLast`, `__poDbg` NON sono esposti in produzione
  normale. Flag esplicito in `src/renderer/src/debugGlobals.ts`: build DEV,
  query `?mh-debug=1` (il main la aggiunge con `--remote-debugging-port` o
  `OPLAY_DEVTOOLS=1`, quindi gli audit CDP funzionano invariati), oppure
  `localStorage 'mh-debug'='1'` su telefono/web. `window.__mhBack` resta:
  è il contratto col tasto indietro Android, non diagnostica.
