# OPLAY — Multi-utente, remoto, Android, pairing

> Parte delle note per agenti: indice in [`AGENTS.md`](../../AGENTS.md).
> Contenuto spostato verbatim da AGENTS.md nella riorganizzazione Fase 2.4
> (dicembre 2026): questa è la fonte unica per gli invarianti di quest'area.

## Multi-utente (profili)


- Ogni dato "personale" è scope-ato per `user_id` lato server: events, playlists,
  burned_cds, taste_profile, remote_likes, track_likes (like per utente su tracce
  condivise), prefs (`u<id>:mh-pref-*`), search_picks (`u<id>|<query>`).
  I file MP3/`tracks` restano CONDIVISI tra i profili — `listTracks(u)` risolve
  `liked` via subquery EXISTS su track_likes.
- **Tutti gli handler in `handlers.ts` ricevono `u` come PRIMO argomento**, iniettato
  dal chiamante: ipc.ts passa `desktopUser()` (settings.currentUser validato),
  remote.ts il profilo AUTENTICATO dal token (vedi sotto). MAI fidarsi di
  un user_id negli args del client. Chi ignora `u` lo dichiara `_u` comunque.
- **Auth remota a due livelli** (`authed()` in remote.ts, tabella `devices`,
  servizio `services/devices.ts`):
  · **codice condiviso** (`settings.remoteToken`, Impostazioni → Telefono) =
    credenziale ADMIN/bootstrap: vive sul PC, non si conserva sui telefoni né
    viaggia più nel QR (che ora porta un codice monouso, vedi Pairing). Da
    remoto può leggere qualsiasi profilo via `X-MH-User` (compatibilità +
    admin) e usare i canali admin-only (`device:*`, `users:remove/rename`,
    `pairing:open`, `pairing:code`).
  · **token per device** (192bit, nel DB solo sha256) mintato da `/pair` o
    `device:register`: legato a UN `user_id`. Il profilo della richiesta è il
    BINDING — `X-MH-User` viene IGNORATO; la risposta porta `X-MH-Bound-User`
    così il client ri-allinea `conf.user` se il PC ha riassegnato il device.
    `user_id NULL` = pairato ma non associato: può solo `users:list`,
    `device:claim` e `device:whoami` (livello bootstrap, Fase 1.1). Gli orfani inattivi >30gg vengono
    potati dalla manutenzione (un pairing abbandonato non resta valido). Un
    device non legato che chiama un
    canale dati con `X-MH-User` valido fa claim IMPLICITO (compatibilità con
    client pre-claim: stesso livello di fiducia, il token l'ha già consegnato
    il pairing autorizzato dal PC). Ogni uso è contato in `usage` come
    `implicit-claim` — quando resta a zero nel report il ramo è eliminabile.
  · **claim/rebind**: il primo claim è libero; ri-legare un device già associato
    richiede la finestra «Accoppia telefono» aperta sul PC (403 altrimenti → il
    renderer mostra l'attesa e riprova con `watchClaimWindow`) oppure l'admin
    via `device:setUser`. Revoca = `device:revoke` (DELETE dalla tabella → 401).
    Eliminare un profilo slega i suoi device (`unbindUserDevices`) → tornano
    "da associare", NON ri-pairing.
- `users:setCurrent` è desktop-only (allowlist remota → 403 da remoto);
  il profilo di un dispositivo remoto è il binding del suo token — `conf.user`
  sul client è solo cache/UI, riallineata da `X-MH-Bound-User`.
- Header `X-MH-User` inesistente/non numerico → 401 'profilo non valido' sulle
  chiamate dati COL CODICE CONDIVISO (il client mostra la SCELTA PROFILO
  conservando il pairing — flag 'mh-pick-profile', NON resetToPairing); header
  assente → primo profilo esistente (id=1 è eliminabile: ripiego come
  desktopUser, mai utente fantasma). Con un device token l'header non vale niente.
  ECCEZIONE: `/api/info` (probe di salute) NON valida il profilo — un client con
  profilo stale deve comunque rilevare che il PC è vivo.
- Lista profili VUOTA dal gate (server legacy senza users:* → 404 → []) →
  fallback compatibilità: si entra come profilo 1, mai vicolo cieco.
- SSE morto ≠ API morta: `es.onerror` NON marca offline (reti mobili tagliano
  le connessioni lunghe) → chiude + scheduleReconnect → il probe /api/info
  decide. `setOnline(false)` solo quando TUTTI gli indirizzi (base+alts)
  falliscono. Watchdog 8s su EventSource in CONNECTING (TCP aperto, mai OPEN).
  `call()` su errore di rete fa setOnline(false) + retryNow() (recovery kick).
  Rate-limit sui fallimenti di auth (`authThrottled` in remote.ts): >30 401/min
  per IP → 429 (401 infiniti gratuiti = brute-force/revoked-loop amichevoli).
  prefsSet rifiuta chiavi fuori da `^mh-pref-[a-z0-9-]{1,48}$` e valori >256KB
  (la queue reale arriva a ~100KB).
  **Segreti mai via API** (`remoteGuards.ts`): `SECRET_SETTINGS` =
  `remoteToken`/`spotifyClientSecret`/`spotifyRefreshToken`/`lastfmApiKey`
  redatti a `REDACTED` ('••••••••') su `settings:get` E sul broadcast SSE
  `settings:event` per TUTTI i remoti, admin incluso (un telefono non deve
  ritrovarsi il codice admin in `mh-settings-cache`). Il placeholder è
  strippato in `sanitizeRemoteSettings` — un salva-impostazioni dal telefono
  non può sovrascrivere il segreto vero col placeholder. `remote:info`
  (espone `token` per il QR desktop) è livello admin nell'allowlist. Se si
  aggiunge un campo segreto a Settings va messo in SECRET_SETTINGS.
- Timeout per-canale (`CALL_TIMEOUTS` in renderer/remote.ts): 10s default decide
  "PC morto"; i canali che fan-out sul PC (search 40s, rec:*/trends 45s,
  yt:* dettagli 30s) hanno budget proprio. Su timeout il catch fa
  un probe /api/info prima di marcare offline: PC vivo → la chiamata fallisce
  SOLA (niente banner, niente fallback diretto ytCall); PC muto → offline+retry.
- Installer NSIS: l'app è tray-resident (la X nasconde) → `build/installer.nsh`
  (taskkill /F /IM MasterHype.exe in customInit/customInstall/customUn* macros)
  o l'installer trova i file bloccati e fallisce.
- Firma EXE: `signtoolOptions.certificateSubjectName: MasterHype` in
  electron-builder.yml → cert self-signed `CN=MasterHype` in
  `Cert:\CurrentUser\My` (EKU code-signing, scade 10/2031, thumbprint
  376BF05B…9389). Dà publisher name + timestamp DigiCert, NON toglie
  SmartScreen (cert CA o Azure Trusted Signing servirebbero). Ricrearlo:
  `New-SelfSignedCertificate -Type Custom -Subject 'CN=MasterHype'
  -CertStoreLocation Cert:\CurrentUser\My -KeyExportPolicy Exportable
  -KeySpec Signature -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm sha256
  -NotAfter (Get-Date).AddYears(5) -TextExtension
  @('2.5.29.37={text}1.3.6.1.5.5.7.3.3','2.5.29.19={text}')`. Senza la
  sezione signtoolOptions electron-builder ≥26.18 salta la firma in silenzio.
- **Allowlist canali remoti con livelli** (`remoteGuards.ts`, Fase 1.1):
  `REMOTE_CHANNEL_LEVELS` classifica OGNI canale IPC come bootstrap/device/
  admin; i non classificati e i `DESKTOP_ONLY_CHANNELS` (`lib:import`,
  `sys:openFolder`, eventi, `app:updInstall`, `users:setCurrent`…) sono
  default-deny 403 da remoto, admin incluso. Burn/erase, `lib:remove`
  globale, gestione coda download, export su disco, `app:updCheck`,
  `users:create` sono admin: un device token bound NON li può chiamare.
  Aggiungere un canale IPC senza classificarlo rompe
  `tests/remote-allowlist.test.ts` (matrice canali×livelli) — è voluto.
  `/media/*` e SSE richiedono binding (o admin): device non associato → 403.
  CORS non è più `*`: Origin eco solo se same-host o localhost (Capacitor);
  `/pair` richiede header `X-MH-Pair: 1` + Origin ammesso. Argomenti remoti
  validati in `src/main/validate.ts` (TrackRef/videoId/limiti) prima degli
  handler; settings validati tipi/range in `validateSettingsPatch`.
- Eliminare un profilo: vietato il proprio (guard handler) e l'ultimo rimasto
  (guard servizio). `deleteUser` pulisce TUTTE le tabelle personali + prefs/picks.
- Renderer: `myUserId()` in remote.ts (conf.user su remoto, 'mh-user' su desktop).
  `store.setUser` sequenza obbligata: pushDirty → **claimProfile (device:claim —
  su remoto lo switch è AUTORIZZATO dal server; 'window' → watchClaimWindow
  attende la finestra «Accoppia»)** → archiveDirtyValues → clearLocalPrefs
  → setLocalUserId → api().users.setCurrent → reload. Le code pendingSync e le cache
  (likes/playlists/home) sono namespacizzate `:u<id>`; i valori dirty non partiti
  si archiviano in `mh-dval:u<id>:*` e tornano al prossimo login di quel profilo.
- Gli eventi prefs broadcast portano `u`: filtrati ANCHE server-side — un device
  SSE registrato come `uid` non riceve i broadcast con `u≠uid` (admin vede tutti,
  device non associato solo quelli senza `u`).
- Conf remota (`RemoteConf`): `devBound` marca il token come per-device —
  `ensureDeviceToken()` al boot converte una conf salvata col codice condiviso
  (legacy) in device token via `device:register`+`device:claim`. `remoteIsAdmin()`
  pilota la UI admin-only (rinomina/elimina profili, lista device).
- Audit: `node scripts/audit-users.mjs <token>` (isolamento API + device token,
  ~37 check) + `node scripts/audit-users-ui.mjs` (switch profilo via CDP, 11 check).

## Remoto / Android


- Il PC è il server di casa: `src/main/remote.ts` (HTTP :48484, CORS ristretto — l'auth
  è il token: codice condiviso admin `settings.remoteToken` OPPURE token per-device
  dalla tabella `devices`, vedi Multi-utente) e `src/main/handlers.ts` = mappa condivisa IPC↔HTTP
- **Niente TLS su LAN — scelta documentata**: traffico in chiaro su 0.0.0.0.
  TLS self-signed sarebbe PEGGIO: cert warning che allenano a cliccare "ignora",
  e WebView richiederebbe onReceivedSslError-bypass (pinning impossibile: IP
  variabile). WPA2/3 cifra già in aria; resta scoperto un attaccante STESSA-
  RETE — mitigazioni deliberate: token PER-DEVICE revocabili (un token sniffato
  vale solo per UN profilo, finché la riga esiste: `device:revoke`/`revokeAll`
  in Impostazioni → "Scollega tutti"), codice condiviso rotabile a caldo
  ("Rigenera" — `authed()` rilegge le settings a ogni request, niente restart),
  QR monouso, token mai nelle URL (proxy SW /__pc/*). Se serve confidenzialità
  vera fuori casa: Tailscale (già supportato, è una VPN cifrata) —
  `remoteViaTailscale()` riconosce un base nel CGNAT 100.64/10 e la riga
  "Questo dispositivo" in Impostazioni lo dichiara all'utente.
  (NON duplicare logica: aggiungere il canale lì, ipc.ts lo registra e remote.ts lo espone)
- `src/renderer/src/remote.ts` — connessione al PC (conf, token, SSE, claim);
  `remoteApi.ts` = specchio di `MasterHypeApi` via HTTP+SSE; `api.ts` sceglie
  `window.masterhype ?? remoteApi`
- Preferenze: DEFAULT = DISPOSITIVO. Le chiavi `mh-pref-*` vivono in localStorage
  e basta (schermata, code player, tema, ordinamenti, opzioni — il PC non deve
  riscrivere quelle del telefono: era il bug "perde tutte le preferenze").
  Si sincronizzano col DB SOLO le chiavi in `SHARED_PREF_KEYS` (persist.ts):
  oggi solo `mh-pref-cdqueue` (artefatto di lavoro comune del masterizzatore).
  Per quelle: `savePref` scrive locale + push `api().prefs.set` (dirty se
  fallisce), hydrate/broadcast live all'avvio e al reconnect; syncPrefs
  cancella anche dal PC le copie stale di chiavi non condivise. IMPORTANTE:
  `syncPrefs` deve completare PRIMA dell'init dello store zustand — per questo
  `main.tsx` importa `./App` dinamicamente dopo l'await; non tornare a import
  statici o la tracklist CD idratata non verrebbe applicata
- Sync live + reconnect (persist.ts/remote.ts): ogni `prefs:set` fa broadcast SSE/IPC
  (`remote:prefs:event` → `applyShared` se la chiave è whitelisted → evento DOM
  `mh-pref-live` che aggiorna store e usePersistedState). `savePref` dispatcha
  `mh-pref-live` ANCHE per le scritture locali (microtask — mai sincrono dentro
  un updater setState), così chiavi lette da più componenti restano allineate
  in-sessione. Scrittura fallita di chiave condivisa (offline o errore server,
  su QUALUNQUE piattaforma — desktop incluso) → "dirty" in `mh-pref-dirty:u<id>` →
  `syncPrefs()` la spinge prima dell'hydrate (pushDirty continua sulle altre
  chiavi: niente break), e hydrate NON applica le chiavi dirty (last-writer per-chiave).
  Idem per `settings`: ogni `setSettings` broadcasta `settings:event` (hook in
  index.ts — copre anche le scritture interne) → App lo applica a store +
  `mh-settings-cache`; al reconnect `loadSettings()` rilegge il canonico DOPO
  drainPending (le patch accodate in `mh-pending-settings:u<id>` sono ormai applicate)
- CD condiviso: `mh-pref-cdqueue` = array di track id ricostruito in `loadLibrary`;
  `downloadToCd` accoda il download sul PC e `pendingCd` aggiunge la traccia al 'done'
  (drainato anche al reconnect)
- Broadcast su mutazione: `lib:changed` è emesso da QUALUNQUE handler che muta
  libreria/like/playlist/profili (handlers.ts — nuove mutazioni devono notificarlo;
  il client debounca 600ms e ricarica libreria+like+profili). `dl:event` porta
  anche tombstone `{...job, removed:true}` da dismissJob/clearFinished — il
  client filtra per id, mai upsert di un job eliminato.
- `rec.station|radio|autoplaylist` accettano `prev?: TrackRef[]` (scaletta già
  mostrata → "Rigenera"): il motore esclude i brani visti dal pool candidati
  (match videoId + baseKey) con riammissione se il pool scende sotto il minimo.
  Il telefono manda `prev` anche a PC spento (dropPrev in offlineRec).
- Stream IP-locked: l'URL googlevideo risolto dal PC vale solo per la WAN del
  PC — via Tailscale/4G (`remoteViaTailscale()`) il device risolve lo stream da
  solo (playerSrc). Il relay `/media/gs` per l'EQ fetcha lato PC = immune.
- `media://audio|cover/:id` vale solo in Electron → remoto usa URL media del PC.
  **Proxy SW `/__pc/*`** (`public/sw.js`): se il service worker controlla la
  pagina (APK/PWA — `swControlled()`), mediaUrl/rewriteMedia/EventSource
  emettono URL SAME-ORIGIN `/__pc/…` e il SW inoltra al PC con `X-MH-Token` in
  HEADER (postMessage `mh-pc-auth` a ogni persistConf/controllerchange,
  persistito in IDB `mh-sw` per i restart del SW; `mh-pc-clear` allo
  scollega cancella il record → /__pc/ risponde 503). Il token non sta più in
  nessuna URL subresource (cronologia, log proxy, Referer). Fallback `?token=`
  dove il SW non si registra (tab browser su http://LAN = contesto non sicuro)
  — è comunque un device token, non la chiave admin. `Referrer-Policy:
  no-referrer` su tutte le risposte remote.ts + meta in index.html: le
  thumbnail esterne (i.ytimg.com) non ricevono mai l'URL di pairing.
  `?token=` in `location` dal QR è comunque strippato subito (replaceState in
  loadConf); il `?user=` SSE è un id profilo, non una credenziale.
  `rewriteMedia` in remote.ts converte gli URL nei JSON
- **iPhone/iPad = web app gratuita da Safari, NON client iOS nativo**: su questa
  macchina non esistono macOS/Xcode e la distribuzione Apple costerebbe; il path
  supportato è QR → Safari → pairing → «Condividi → Aggiungi a schermata Home».
  Invarianti (NON regredire): `index.html` deve avere `apple-touch-icon`
  (180px OPACA generata da make-icon), meta apple-mobile-web-app e
  viewport-fit; `platform.ts` distingue iPadOS desktop-mode col multitouch;
  in Safari iOS non esiste il bypass nativo Android: la modalità «senza PC»
  passa dal relay cloud Cloudflare (vedi sezione standalone sotto) oppure il
  pairing col PC resta la via completa. **Cookie-ponte pairing** (`pairingCookie.ts`
  + remote.ts): le Home-screen web app iOS hanno storage isolato da Safari ma
  ricevono una copia dei cookie al momento dell'installazione. persistConf
  scrive `mh-pair-v1` (payload base64url con base/token/user/devBound/pick,
  SameSite=Strict, NON accettato come auth dal server); loadConf lo adotta solo
  se localStorage è vuota, travasa conf+flag pick, lo cancella dentro la web
  app installata e clearRemoteConf lo rimuove. La scrittura va aggiornata
  anche quando cambia `mh-pick-profile` (riscatto `?pair=` e clear/reset pick).
  L'ordine utente documentato è sempre pairing PRIMA, icona DOPO: iOS copia i
  cookie solo alla creazione dell'icona. Inputs mobile ≥16px in CSS o Safari
  zooma e non ripristina. Test: tests/ios-pwa.test.ts + brand-assets.
- Musica sul telefono (`phoneLocal.ts`): IndexedDB `mh-phone` per i blob (condivisi tra
  profili: stesso file = stesso contenuto, entry con `u` = proprietario) + indice
  metadati PER-PROFILO `mh-phone-index:u<id>` in localStorage (le righe "solo telefono"
  di un profilo non compaiono nell'altro). MAI `getAll()` per elencare (materializza
  tutti i blob in RAM): usare `phoneReconcile()` (getAllKeys + riconcilia indice).
  Righe presenti solo sul telefono entrano in `library` con `phoneOnly: true` →
  niente azioni lato PC (like/eventi vanno per videoId, mai `library.*(id)`).
  Brani scaricati senza passare dal PC (search/like): `phoneVidId(videoId)` = id
  sintetico NEGATIVO (FNV-1a) — mai in collisione con gli id SQLite.
  `phoneMigrateId(from,to)` (in loadLibrary): brano scaricato con id sintetico che
  entra poi in libreria → il blob segue l'id reale, niente doppi download.
  QUOTA: `mh-phone-lru` (localStorage, cross-profilo: {id,addedAt,size}) traccia
  l'ordine dei download — QuotaExceededError in downloadToPhone →
  `phoneEvictOldest(need)` cancella i più vecchi e riprova UNA volta; lo store
  aggiorna badge/righe phoneOnly. Record legacy pre-LRU sono seedati addedAt:0
  (primi candidati all'eviction, com'è giusto). Proattiva: `navigator.storage.
  estimate()` a inizio download — sotto 64MB liberi l'eviction parte PRIMA.
  INTEGRITÀ: body troncato (TCP RST) → fetchTrackBlob torna null (fallback
  diretto); nel percorso diretto Content-Length≠size o <1KB → errore, MAI
  persistere blob "completi" fasulli. Indice localStorage non transazionale:
  la garanzia è phoneReconcile al boot (meta/`u` sono nel record IDB).
  EVICTION ORIGINE: al primo open IDB `ensureStoragePersistence()` chiama
  `navigator.storage.persist()` (solo isRemote): senza, l'origine è
  best-effort e Chrome può sfrattare TUTTO (blob + code) sotto pressione
  quota. Nell'APK/WebView è concesso quasi sempre; in un tab http://LAN può
  essere negato (warn in console) — dipende dall'engagement del browser.
  PLAYBACK: `phoneAudioUrl` restituisce `/__phone/<id>` servito dal SERVICE WORKER
  (`public/sw.js`, già registrato in main.tsx) con Range support — NON un blob: URL.
  Motivo: l'audio mp4 di YouTube oggi arriva frammentato (DASH/fMP4, `ftyp dash` +
  sidx + moof/mdat); `<audio src=blob>` lo rifiuta (MEDIA_ELEMENT_SRC_NOT_SUPPORTED)
  e anche MSE lo scarta su WebView, mentre via HTTP(S) suona — il SW replica
  esattamente il delivery di googlevideo. Fallback a blob: se SW indisponibile
- Modalità autonoma (`renderer/src/direct.ts`): PC giù + telefono online → YouTube diretto
  via youtubei.js **`/web.bundle`** (chunk lazy `browser-*.js`): il dist multi-file
  crea circular import che Rollup appiattisce con ordine errato → TDZ
  "Cannot access 'TabbedFeed' before initialization" a runtime. MAI tornare a
  `import('youtubei.js')` nel renderer — lì dentro usare `youtubei.js/web.bundle`
  (types identici). `Innertube.create({generate_session_locally:false})`: la
  sessione reale (fetch sw.js_data) dà un visitorData emesso da YouTube — quello
  locale viene rifiutato dal GVS. Fetch custom `mhFetch`. Parsing InnerTube
  condiviso in `src/shared/ytparse.ts` (usato da ytmusic.ts e direct.ts — NON
  duplicare): `collect` fa MERGE dei duplicati (le pagine filtrate completano
  durata/album mancanti nel layout base a ItemSection singole), `finalizeSearch`
  (topResult con artist/duration dal sottotitolo, artista top propagato ai brani,
  correctedQuery), `applySearchFilters` (chips Brani/Album/Artisti/Playlist+
  video, cap per categoria), `rankArtists` (ascoltatori mensili > iscritti,
  dedupe per nome), `searchSuggestions` (chiamate `yt:searchSuggest` su IPC e
  `getSearchSuggestions` diretto — le suggestion vivono in sezioni annidate,
  mai iterare `s.contents` come item), `isEmptyPageError` (InnertubeError
  "Could not extract contents"/"tab" = pagina vuota → risultato vuoto onesto,
  NON errore). `search(query, expand=true)`: expand=false per lookup interni
  (stream healing, offlineRec, selftest) che non devono pagare i filtri.
  Fallback in remote.ts via `ytCall(remote, direct)`: scatta SOLO su
  errore di rete (isOnline=false), mai su errori applicativi del server.
  Stream: cascata client `getBasicInfo(id,{client})` — **TV_SIMPLY
  (TVHTML5_SIMPLY) è oggi il client che produce URL videoplayback NON gated**
  (206 anche sull'ultimo byte); ANDROID_VR/IOS/WEB v16-era sono quasi tutti
  gated (sps=2: solo il primo ~1MB servito, range a offset>0 → 403). OGNI URL
  candidato va VALIDATO con `probeStreamUrl` (Range sull'ultimo byte via clen)
  — un URL risolto non è detto che suoni. PoToken: `potoken.ts` (bgutils-js)
  minta content-bound (videoId) e GVS-bound (visitor ID decodificato da
  ProtoUtils.decodeVisitorData — NON il protobuf intero); la VM BotGuard e il
  decipher player (Platform.shim.eval) girano nell'iframe `public/po.html`
  (CSP permissiva scoped: la pagina principale vieta eval) — jintr NON basta
  per BotGuard (usa DOM/trustedTypes) e WebPoMinter.create è inutilizzabile
  cross-realm (instanceof Function): usiamo il minter inline. Diagnostica
  on-device: `window.__poDbg` (stage pipeline) e `window.__ytDbg` (per-client).
  Minter morto = stream gated che muoiono a ~1MB: `potTokenDown()` + evento
  DOM `mh-stream-warn` accendono il chip "stream a rischio" nel player;
  `mh-stream-phase` (resolve/heal/audius) mostra la fase durante il buffering.
  Senza minter la cascata taglia dopo 2 client tutti-probe-fallite (gatedBail):
  niente raffica di richieste Google né minuti di attesa muta.
  CORS: Innertube/googlevideo non mandano ACAO →
  nell'APK `mhFetch` usa `CapacitorHttp` (nativo); input può essere Request|URL|stringa —
  il method sta nel Request, il body in init. In browser il fallback diretto è degradata
  (playback <audio> ok, search/download no). ATTENZIONE alla risposta nativa
  (`HttpRequestHandler.readData`): con `responseType:'arraybuffer'` `data` NON è sempre
  base64 — Content-Type JSON arriva come oggetto GIÀ parsato (riserializzare), errori
  HTTP ≥400 non-JSON arrivano come testo grezzo dall'errorStream (niente atob), e status
  204/205/304 richiedono body null nella Response. Inoltre va SEMPRE rimosso
  `accept-encoding` dagli header inoltrati (youtubei.js dichiara gzip ma lo stack nativo
  non decomprime header espliciti — senza header OkHttp fa gzip trasparente da sé).
- **Segnali di riproduzione — invarianti (NON regredire, il telefono è il
  device di ascolto principale)**:
  · l'evento `play` nasce alla PROVA DI AUDIO REALE (≥1s suonati, in
    PlayerBar) — MAI all'intento in store.play: uno stream che fallisce in 4G
    non produce più +1 fantasma, e gli artisti difficili da streammare non
    risultano sopravvalutati;
  · lo `skip` lo registra SOLO `flushListen` al cambio brano (abbandono <50%
    durata) per TUTTI i percorsi — MAI nei bottoni: il bottone di NowPlaying
    lo registrava anche lui → UN gesto = 2 skip = −2 sull'artista e soglia
    negativeTracks (≥2) scavalcata con un solo skip;
  · un `hide`/dislike appena registrato sopprime lo skip di abbandono sullo
    stesso brano (`skipGuard.ts`, consuma-una-volta, scadenza 10s): il gesto
    vale −2, non −3;
  · regressioni coperte da `tests/playback-signals.test.ts` (unitari + scan
    strutturale dei sorgenti).
- Code offline (`pendingSync.ts`): like lib/remoti + eventi play/skip/hide +
  searchPick + listen(≥30s) + ops playlist (create/remove/rename/add/removeTrack/
  move + `createWith` composta per "salva scaletta") + `mh-pending-dl` (download
  sul PC, dedup per videoId) + `mh-pending-settings` (patch single-slot merged)
  fatti col PC spento restano in localStorage (`mh-pending-*:u<id>`, per profilo,
  last-write-wins, cap 100-300) → `drainPending()` al reconnect SSE prima del reload
  dati (trigger in App.tsx su onReconnected). `drainOne` fa merge anti-race (item
  accodati DURANTE il drain sopravvivono), salta id non risolvibili e droppa dopo
  3 tentativi (`__tries`) — ma il drop NON è più silenzioso: `drainPending`
  **Writeback incrementale ogni 25 consegne**: le code del telefono primario
  sono grandi e un drain lungo può essere interrotto (swipe-away/crash) —
  senza, gli item già consegnati ripartivano duplicati al drain successivo.
  **Dedup server-side (events.eid)**: il client genera una chiave uuid
  ALL'INTENTO del segnale (recordRemote/recordListen) — la chiamata live e
  l'eventuale copia in coda portano la STESSA chiave, quindi anche una
  risposta persa dopo il processing non duplica mai. Senza eid (item legacy)
  vale la firma esatta tipo+videoId+ts al millisecondo. recordEvent ritorna
  boolean: play_count si incrementa SOLO se l'insert è avvenuto davvero
  ritorna `{sent, dropped, resurrected}` e il toast al reconnect dichiara le
  modifiche perse. `DeadOp` = drop immediato per errori definitivi. Playlist
  LOCAL-FIRST: le playlist create offline hanno id temporaneo NEGATIVO
  (visibili subito in UI via overlay), la mappa `mh-pl-idmap:u<id>` sopravvive
  ai reload e rimappa ANCHE id positivi (playlist resuscitata, vedi sotto);
  al drain il `pl:create` ottiene l'id vero e TUTTE le op successive vengono
  riscritte col remap prima di partire. Le op su brani non in libreria usano
  `pl:addRef` (TrackRef completo: il PC scarica e aggiunge quando pronto via
  `playlist-pending.json` in userData — scadenza 30gg); su PC vecchi senza
  addRef il client ricade su `pl:add`. create+delete offline prima del drain →
  compattazione (le op si annullano e non partono mai).
  CONFLITTI (edit-vs-delete e concorrenza tra device):
  · Op su playlist eliminata sul PC → 'Playlist non trovata': remove/
    removeTrack/move/reorder = successo idempotente (obiettivo già raggiunto);
    rename/add/addRef → `resurrectPlaylist` ricrea la playlist dallo stato
    OVERLAY (cache+coda = ciò che l'utente vede), idMap rimappa le op restanti
    sul nuovo id. Mai più di una resurrezione per playlist per drain.
  · 'move' ±1 sul server divergerebbe sotto edit concorrenti → a fine drain si
    accoda un'op 'reorder' (pl:reorder, id QUEUE per l'overlay) con l'ordine
    snapshot preso AL SEND dell'ultimo move (la coda contiene ancora tutte le
    op → intento completo). Server: righe citate nell'ordine dato + non citate
    in coda — deterministico, l'ultimo drain vince (LWW documentato).
  · 'tasteReset' è un CONFINE TEMPORALE: i segnali gusti (like/eventi/listen)
    si drenano in due fasi — ts ≤ reset prima del reset (saranno azzerati,
    storia conservata), ts > reset dopo (senza sarebbero cancellati pur essendo
    successivi: le code sono separate e senza fasi il reset drenava sempre per
    ultimo). Item senza ts = post-reset (conservativo).
- Telemetria dal campo (`fieldDiag.ts`): `diag.report` fallito per rete giù si
  accoda in `mh-pending-issues` (cap 150) e risale al reconnect insieme a
  `mh-stream-clients` (cap 300 — un campione `{client,ms,ok,device}` per ogni
  tentativo-client della cascata streamUrl). `drainFieldDiag()` (chiamato dal
  resync in App.tsx) replica la semantica pendingSync: stop su errore di rete,
  retry budget ×2 sugli errori applicativi, merge-safe. Server: tabella
  `client_stats` + canale `diag:streamStats`; l'aggregato 7gg per client è in
  `IssueStats.clients` e nell'exportReport ("Client stream") — si legge quale
  client Innertube sta morendo senza aprire __ytDbg. `direct.ts` marca anche
  `stream-dead` quando l'HEAL riesce (il videoId originale entra in
  bad_streams e viene saltato in futuro) e segnala 'cascade' via
  `mh-stream-warn` dopo 3+ risoluzioni fallite di fila (chip "stream a
  rischio" nel player, cooldown 15min). fieldDiag non importa remote
  staticamente (remote→direct→fieldDiag sarebbe ciclo): il drain usa
  `import('./remote')` lazy.
- Fallback funzionalità server-side (`offlineRec.ts`): con PC spento rec.suggest/
  autoplaylist/stazioni/radio/trends si approssimano da libreria+like
  cachate + directSearch/directCharts/directUpNext. Le scalette generate dal PC
  si conservano in `mh-auto-cache:u<id>:<key>` (prima scelta offline), i trends in
  `mh-trends-cache:u<id>`. `addDownload`/`downloadToCd` a PC spento accodano in
  pendingSync invece di fallire; `settings.set` va in coda merged (toast onesto,
  mai finto successo). Il burn resta PC-only (hardware).
- Suggerimenti autonomi (4G/PC spento): il profilo gusti è `tasteRowsOffline` =
  cache PC `mh-taste-cache:u<id>:<kind>` (envelope TIMESTAMPATA `{at, rows}`) +
  segnali locali (mergeTaste), fallback `localTaste` standalone puro.
  **Parità piena, non approssimazione** (tests/phone-taste-parity.test.ts):
  mergeTaste replaya i segnali pendenti sopra lo snapshot con la stessa
  semantica di bumpTaste (foldTasteSignals: decade dall'ancora poi somma) →
  i gusti invecchiano e i blocchi si estinguono in ~90gg anche a PC spento
  per mesi; `localSkipKeys` usa la REGOLA del PC (conteggi DECADUTI
  negUnitWeight/negBuried: sk ≥ 1.5 E sk > pl, su titolo base — un solo skip
  fresco è sotto soglia, gli unlike NON entrano: pesano sull'artista; skip
  vecchi sbiadiscono anche in coda/compattato — perdono temporale in parità);
  `localAffinity` ordina preferiti/top/mix per saldo
  brano decaduto (cache PC `mh-aff-cache` dal canale `lib:affinity` + segnali
  pendenti) — mai più playCount grezzo; `localContextBoosts` fonde la griglia
  oraria storica del PC (`lib:ctxgrid` → `mh-ctx-cache`, grezza [artist,hour,
  weekend,n] su 120gg: il filtro ±2h/feriale-festivo si applica alla LETTURA,
  mai all'ora del download della cache) coi segnali pendenti; `localCooc`
  fonde le coppie storiche (`lib:cooc` → `mh-cooc-cache`, chiavi norm come
  artist_cooc) con quelle del log pendente a forza sommata — la storia
  pre-offline non è più un residuo scoperto. Un tasteReset accodato ignora
  entrambe le cache (ripartire da zero azzera anche le abitudini);
  lo spillover generi (`spillGenres.ts`: tag ID3 libreria → iTunes →
  MusicBrainz, cache per-artista) applica TAG_SPILL come il PC
  (`artistGenreTags`: UNIONE di iTunes primario + nuvola Last.fm + tag
  MusicBrainz — non più la prima fonte che risponde, o la nazionalità
  'italian' spariva per chi aveva il primario iTunes — più ID3 del file;
  la conoscenza del PC arriva al telefono dal canale device `lib:genreknow`
  → `gcMergePc` nella cache `mh-itunes-genres`, il PC vince i conflitti
  perché la sua cache è quella migrata al match esatto; cache telefono
  azzerata una volta al passaggio v2 come quella PC;
  `applyArtistSignal` non deve chiamare `lastfmArtistTags` diretto — senza
  chiave il profilo resta muto; regressione in tests/taste-spillover.test.ts
  e tests/genre-gate.test.ts). I like su tracce LIBRERIA accodati offline contano nei gusti
  (queueLibLike porta artista/titolo). Regole: autocomplete `yt.suggest` antepone
  `localSuggestArtists` (artisti del profilo che matchano il prefisso) ai
  suggerimenti YouTube — mai lista vuota, mai sconosciuti in testa;
  `offlineSuggest` (Home "Per te") è async: correlati upNext sui semi più amati
  con `reason` "perché ascolti X", mai brani già posseduti, certezze locali solo
  se la rete non dà niente (cache 30min in `mh-auto-cache:u<id>:sugg:local`);
  le pool di scoperta (`tasteSeededPool`) partono da upNext dei propri semi —
  le classifiche globali sono quota minore, mai dominanti; i mix/radio di
  genere (`genrePool`) si seminano dalle tracce proprie di quel genere o dai
  risultati del genere stesso, MAI dai like generici. Tag spazzatura (seen live/favorites/vocalists/misc…)
  filtrati dall'UNICO `JUNK_TAGS`/`cleanTags` di offlineRec — Home, Stazioni e
  Playlist lo condividono, mai duplicare set locali.
  **Gate genere offline `itunesGate`** (parità del gate Last.fm del PC):
  i candidati delle stazioni di genere vengono verificati — prima fonte il tag
  `genre` della libreria cachata (gratis, offline-puro), poi iTunes Search API
  (`primaryGenreName`, preferiti del profilo PRIMA, pacing+retry+circuit-breaker
  `__itunes_blocked` 10min su 403/429), fallback MusicBrainz solo sui preferiti
  non verificati (~1req/s). Regex accept per famiglia in `ITUNES_ACCEPT`
  (normText su entrambi i lati). Mai svuotare: se il gate stronca >50% la
  pool passa com'era. Anche `offlineContinue` lo applica ai contesti
  `station:`/`radio:genre:` (niente drift a coda finita).
- Boot veloce col PC morto: `call()` ha timeout 10s + FAIL-FAST se `isOnline()===false`
  (mai attendere TCP timeout su host morto). Stato online persistito in `mh-was-online`:
  chi usa il telefono lontano dal PC riparte in modalità autonoma, il probe /api/info
  (timeout 5s) corregge se il PC è tornato. SSE è probe-first (`ensureEvents` →
  `probeRemoteHealth` → `openEvents`): MAI aprire EventSource su host non verificato.
  `syncPrefs()` ha reentrancy guard (boot + reconnect possono correre insieme) e il boot
  in main.tsx la limita a 3.5s. `warmup()` in direct.ts precarica Innertube in idle.
  Backoff reconnect ≤60s + pausa probe mentre `document.hidden` (batteria); se il base
  è CGNAT/Tailscale `probeOrder` riprova gli alts LAN prima (rielezione rotta migliore).
- Cache read-only remoto (`cached()` in remote.ts): `playlists.list` → `mh-pl-cache:u<id>`,
  `remoteLikes` → `mh-likes-cache:u<id>`; libreria → `mh-lib-cache:u<id>` (in store —
  il flag `liked` è per-utente, la chiave legacy non namespaced è migrata); Home →
  `mh-home-cache:u<id>`; settings → `mh-settings-cache`, users → `mh-users-cache`.
  Solo letture: le scritture offline falliscono o vanno in pendingSync.
  Ogni scrittura di cache marca `mh-cache-fresh:u<id>` (`markPcFresh()`/`pcFreshAt()`
  in remote.ts): il banner offline mostra "dati di <N> fa" — lo stato stale del
  boot a PC morto dichiara la sua età invece di fingersi attuale.
- PlayerBar: `srcOf` fa ping Range 0-0 (3s) al file del PC prima di fidarsi (finestra
  probe — conta SOLO ok/404 dal server vero: il SW risponde 503/502 anche con fetch
  riuscita e NON vale come "PC vivo") e l'heal (`attemptHeal`, 1×/videoId/sessione)
  ripara ANCHE i filePath su remoto via copia telefono → stream diretto (skipPc).
  Watchdog: 30s senza loadedmetadata o 12s di stalled/waiting → heal/skip.
  Freno skip-cascade: 3 fallimenti di fila senza che un brano suoni ≥30s → pausa
  + toast, MAI svuotare la coda a colpi di next. Prefetch next-track salta in
  modalità autonoma e se il brano è già sul telefono.
- Stream da remoto (`ytCallStream` in remoteApi.ts): `streamUrl`/`playStream`/
  `videoUrl` su QUALUNQUE errore remoto (anche applicativo/timeout, non solo
  offline) ripiegano sulla cascata diretta del telefono — è più robusta della
  risoluzione yt-dlp del PC (validazione ultimo byte + PoToken); il fallimento
  resta in telemetria (kind 'pc-stream'). Vale SOLO per la risoluzione stream:
  gli altri canali mantengono "errore applicativo ≠ offline, niente fallback".
- Validazione stream lato PC (`downloader.playStream`): ogni URL risolto (anche
  dal heal) passa la probe sull'ULTIMO byte come `probeStreamUrl` in direct.ts —
  gated → markBad + candidato successivo, niente URL che muoiono a ~1MB consegnati
  ai client. Budget complessivo 25s (< timeout call 30s): oltre, il lavoro
  resterebbe orfano perché il client ha già saltato.
- Connettività remota: l'evento `offline` del browser NON marca il PC morto
  (Wi-Fi senza internet ≠ PC giù) — si lancia `probeRemoteHealth` che decide
  (e chiude un EventSource rimasto aperto se fallisce tutto). Il probe al
  failover prova `conf.base` poi gli ALTS in PARALLELO (era seriale: N×5s).
  `altAddresses` esclude le schede virtuali (vEthernet/VMware/VirtualBox/WSL/
  Docker/Pseudo/Loopback/Bluetooth): IP "LAN" irraggiungibili dal telefono.
  `resync` al reconnect è throttlato 60s sui reload pesanti (drain code sempre).
  SW `proxyPc` propaga `req.signal` alla fetch upstream: gli abort di <audio>
  uccidono lo stream sul PC invece di lasciare download zombie.
- Protocollo /api/call (`call()` in remote.ts): risposta valida SOLO se contiene `r`
  o `e` — un 200 senza envelope (captive portal, proxy, body non-JSON) è errore di
  RETE (offline+probe), mai `undefined` risolto né 401 fasullo. Senza questo check
  le cache venivano avvelenate con la stringa "undefined" (playlist/like "persi"),
  prefs.set fingeva successo (dirty perso → valore vecchio del PC sovrascriveva la
  modifica → preferenze "perse") e yt.search risolveva undefined → `fast.songs` crash
- 401 tardiva (race): `resetToPairing`/`resetToProfilePick` NON cancellano né
  flaggano se la conf in localStorage ha un token DIVERSO da quello in memoria
  (`confRewritten()`) — una fetch in volo col vecchio token non può buttare un
  pairing più recente scritto nel frattempo
- Failover multi-indirizzo (`remote.ts` renderer): `conf.alts` imparato da `/api/info.alts`
  (il server pubblica TUTTI i suoi IP, LAN prima). Al failover va SEMPRE chiuso l'EventSource
  (`es.close(); es=null`) prima di `ensureEvents()`, altrimenti resta CONNECTING sul base morto
- Dev build lanciata come `electron out/main/index.js` usa userData `%APPDATA%/Electron`
  (nome app "Electron") → token remoto DIVERSO dall'installato (`%APPDATA%/masterhype`)
- Masterizzazione: UNA alla volta (`burnMutex` in burner.ts) — PC e telefono non possono
  avviare due burn insieme. `burn:start` ri-risolve le tracce per id dal DB: i client
  mandano solo metadati, mai fidarsi dei filePath remoti
- Server remoto: stream media SEMPRE con destroy su res 'close' (ogni seek abortisce la
  request → fd leak senza). `/api/prefs` accetta SOLO chiavi `mh-pref-*`
- DB: `PRAGMA foreign_keys = ON` obbligatorio (SQLite lo disattiva per connessione)
- Android: Capacitor 7 (`capacitor.config.ts`, webDir `out/renderer`), progetto in `android/`,
  `usesCleartextTraffic=true` nel manifest (il server LAN è http://). Plugin app-locale
  (non npm): `MediaSessionPlugin` + `PlaybackService` (foreground `mediaPlayback`, wake lock,
  noisy→pause) registrati in `MainActivity.onCreate`. JS: `nativeMedia.ts`
  (`initNativeMedia` in App.tsx, `pushMediaSession` da PlayerBar — l'artwork va al
  servizio come URL http(s) ASSOLUTO `/media/…?token=` (gli `/__pc/` del SW sono
  path relativi: `new URL` in Java falliva → niente copertina su lockscreen) o come
  data: URI dal blob IndexedDB del telefono (`artPhoneId`, decode Base64 in Java,
  tetto 400KB per il binder; mai blob:) → azioni notifica/lockscreen/BT arrivano come eventi 'action'
  (seek via evento DOM `mh-media-seek`). Senza il servizio Android uccide il processo
  in background e l'audio si ferma — è la parità col tray-resident del PC.
  MAI richiedere audio focus nel servizio: Chromium/WebView lo gestisce già per <audio>
  e una requestAudioFocus parallela finisce in AUDIOFOCUS_LOSS ~1s dopo il play →
  l'emit('pause') si auto-pausa (bug reale v0.2.2). Chiamate/audiofocus li gestisce
  Chromium, non il servizio.
  VINCOLO STRUTTURALE (documentato, non bug): il decoder vive nella WebView —
  se l'OS uccide il RENDER process l'audio si ferma comunque; il servizio è una
  shell sopravvivenza+controlli, non un player. Mitigazione implementata:
  `onRenderProcessGone` → `renderCrashed` + `recreate()`; il servizio conserva
  l'ultimo stato in statici `last*` (videoId/playing/positionMs, azzerati in
  onDestroy) → `resumeState` plugin → `crashResume()` in App.tsx riparte il
  brano (match su videoId) e `mh-resume-seek` riporta la posizione a
  loadedmetadata. Niente auto-play su avvio normale (crashed si consuma a
  una lettura). Ripresa TOTALE richiederebbe un player nativo (ExoPlayer):
  non pianificato.
- E2E su emulatore: `adb forward tcp:9229 localabstract:webview_devtools_remote_<pid>` → CDP della WebView
- WebView < 99 (es. emulatori Android 12 stock) NON supporta @layer di Tailwind v4 → UI senza stili;
  su device reali la WebView si aggiorna da Play Store
- Tray-resident: chiudere la finestra NON esce (nasconde nel tray — il server resta su per il
  telefono). Uscita vera solo da tray → "Esci". `window-all-closed` non deve chiamare `app.quit()`
- Reconnect SSE (`remote.ts` renderer): `sawOffline` distingue il primo connect (boot) da una
  riconnessione vera — i callback `onReconnected` (syncPrefs, drainPending, reload) scattano SOLO
  se in sessione siamo stati offline, altrimenti il boot farebbe doppio lavoro
- Rete di sicurezza UI: `unhandledrejection` globale in store.ts → toast. Gli errori
  `offline`/`non configurato`/`unauthorized` sono attesi e NON toastano (ci pensa il banner).
  Le azioni utente importanti hanno comunque catch locali con messaggi contestuali
- `direct.ts` (modalità autonoma): `directPlayStream` replica l'auto-riparazione del PC
  (search per artista+titolo su videoId candidati) — non ridurla a streamUrl semplice.
  In riparazione i video normali della ricerca YouTube generica vanno PRIMA dei
  song-id YT Music/"Topic" (`healCandidateList`): questi ultimi sono spesso
  gated dall'anti-bot ("Sign in to confirm you're not a bot"), mentre un video
  ufficiale/lyric pertinente resta servibile. La pertinenza è filtrata con
  `audiusMatch`; senza candidati pertinenti si usa l'ordine grezzo. Test:
  tests/direct-heal.test.ts.
  `mhFetch` (CapacitorHttp) readTimeout 300s perché porta anche i download MP3 interi
- Il filtro `mh-pref-*` è nell'HANDLER (`prefsSet` in handlers.ts), non solo nella route
  `/api/prefs` — `/api/call` e IPC desktop passano dalla stessa mappa

## Modalità "senza PC" (standalone) + auto-aggiornamento APK


- **Relay cloud browser/iOS** (`cloud/relay/`, `src/renderer/src/cloudRelay.ts`):
  una Worker Cloudflare unica serve la web app compilata (`out/renderer`) e
  espone `/proxy`/`/media` con allowlist YouTube/googlevideo, niente cookie/
  authorization, rate-limit per IP e byte in streaming. Fase 2.5: tetti reali
  sui byte (body richiesta letto a chunk fino al cap, risposta contata in
  streaming, mai fidarsi del solo Content-Length), budget byte/minuto e
  banda byte/secondo per IP best-effort in-isolate (non quota contabile:
  isolate multipli/effimeri), fail-closed configurabile
  (`RELAY_FAIL_CLOSED`, default true: binding rate-limit assente/in errore o
  config invalida = 503; false = disponibilità, tetti byte/banda restano),
  contratto header validato (alias `x-mh-origin`/`x-mh-referer` solo https
  host YouTube, UA/header Innertube/Range con forma e lunghezze limitate,
  violazione = 400 pre-upstream). **Token per installazione vero**
  (decisione Ivano, `cloud/relay/src/installAuth.ts` + `adminAuth.ts` +
  `src/renderer/src/relayIdentity.ts`): invito monouso come prova (account
  sproporzionato, auto-registrazione aperta non è gating), creato da pagina
  admin standalone `GET /admin` protetta da passkey WebAuthn UV o API
  admin con sessione passkey; bootstrap `RELAY_ADMIN_TOKEN` solo prima
  registrazione passkey, dopo NON è admin normale (401
  `bootstrap_disabled` su inviti/revoche/audit/sostituzione passkey) e
  vale solo con finestra emergenza esplicita temporanea
  `RELAY_ADMIN_EMERGENCY_UNTIL` entro 1 ora, uso auditato. QR di persona
  15 min, link remoto 24 h con codice nel frammento URL (mai al
  server/log), riscatto atomico in **D1** (`cloud/relay/schema.sql`, DO
  `RelayInstallRegistry` ripiego/test) con ripresa stessa
  chiave/installazione entro 24 h se la scrittura fallisce dopo il
  riscatto (id installazione deterministico dal thumbprint); in
  `wrangler.jsonc` nessun binding attivo né `database_id` placeholder
  finché il D1 reale non esiste (binding commentato, `/install/*` 503,
  dual-mode proxy). Chiave ECDSA P-256 per
  installazione, privata non esportabile in IndexedDB (Safari/PWA storage
  separati = installazioni separate; storage perso = nuovo invito, locale/
  offline mai bloccati; desktop/Android nativo non usano il relay e non
  creano identità — se servisse, desktop = safeStorage via IPC, mai
  localStorage). Access firmato 24 h header-only, controllo revoca cache
  in-isolate 60 s (registro giù: cache 5 min poi 503), refresh famiglia
  30 giorni rotante solo con proof-of-possession, retry col refresh
  precedente entro grace 120 s idempotente (stesso refresh corrente
  riemesso, risposta persa ≠ furto), riuso oltre grace/più vecchio =
  revoca famiglia. Firma con `kid`: rotazione con chiave precedente in
  overlap solo-verifica (`RELAY_TOKEN_SIGNING_KEY_PREVIOUS` +
  `..._KID_PREVIOUS`) per la vita massima dei token vecchi (refresh
  30 giorni), poi rimozione; kid sconosciuto/config incoerente = 503. Media: cookie HttpOnly same-origin `Path=/media` oppure
  ticket firmato 10 min legato a installazione+URL esatto; mai access lungo
  in query. Rotazione chiave vecchia+nuova firma, auto-revoca firmata,
  revoca operatore, audit minimo retention 90 giorni. Segreti solo
  `wrangler secret` (`RELAY_TOKEN_SIGNING_KEY`, `RELAY_ADMIN_TOKEN`), mai
  vars/log/git/report; device token pairing PC mai mandato al relay.
  Migrazione dual-mode: enforcement (`RELAY_REQUIRE_INSTALL_TOKEN`) spento
  finché 95% installazioni attive registrate o 2 release/30 giorni; client
  nuovo contro relay vecchio senza `/install/*` = cache negativa 404 24 h e
  anonimo rate-limitato; rollback non invalida token emessi. Deploy escluso
  finché non ci sono D1 reale, segreti e passkey operatore registrata sul
  dominio reale (passi in `cloud/relay/README.md`).
Limiti tutti via `vars` con default
  larghi anti-abuso (dettagli/tabella in `cloud/relay/README.md`): non
  stringerli senza verificare l'uso iPhone/web senza PC. Nei browser NON nativi
  `mhFetch` instrada SOLO gli host della allowlist e aliasa Origin/Referer/
  User-Agent in `x-mh-*` perché il Worker li ripristini (i browser li vietano);
  googlevideo va su `/media` con quota separata. Gli URL googlevideo sono
  IP-bound verso l'IP che ha risolto la player request: in browser l'URL
  restituito da streamUrl DEVE essere avvolto da `relayMediaUrl` anche
  per `<audio>`, altrimenti l'IP del client non corrisponde. `potoken.ts` non
  è più gated al nativo: in browser le chiamate WAA/gstatic passano dal relay.
  Il marker pubblico `oplay-relay-client/1` non è un segreto; NON trattarlo
  come autenticazione. Deploy/documentazione/rischio termini Cloudflare:
  `cloud/relay/README.md`; test live anti-IP-binding:
  `node scripts/test-cloud-relay.mjs <url>`; audit browser end-to-end (gate,
  standalone, SW, ricerca, playback, seek, PoToken):
  `node scripts/audit-cloud-relay-browser.mjs <url>`. La sorgente dell'URL
  cucito è `src/shared/cloud-relay.json`; su workers.dev il renderer si
  auto-scopre same-origin anche con URL vuoto — e ha precedenza sull'URL
  cucito: una preview/staging testa il PROPRIO /proxy, non produzione.
  Il Worker espone anche redirect branded `/dl/android` e `/dl/windows`
  (302 verso GitHub Releases: quello Windows risolve latest.yml con cache
  10min, fallback sulla pagina release) — sono i link stabili condivisi
  dall'app. Pagine statiche fuori-SPA in `cloud/relay/pages/`: `/download`
  (hub per-piattaforma con auto-rilevamento) e `/guida` (installazione
  illustrata — screenshot REALI catturati dalla produzione con
  `scripts/capture-guide-screens.mjs`, rigenerarli dopo cambi UI). Lo SW
  deve bypassarle sempre: cacharle come index.html avvelena il boot offline.
  Lato app: `src/shared/downloadLinks.ts` deriva i link dal relay base e
  `components/ShareCard.tsx` (Impostazioni → Condividi OPLAY) li mostra con
  copia/navigator.share/QR — test in tests/download-links.test.ts.
- **Standalone**: `mh-standalone` in localStorage (remote.ts). `isStandalone()`
  = flag && nessuna conf — `isOnline()` è `online && !!conf` quindi in standalone
  è SEMPRE false → tutta la macchina offline esistente scatta da sola (ytCall→
  direct, cached()→copie locali, pendingSync accoda). `main.tsx`: `needsPairing`
  = `needsProfilePick() || (!hasRemoteConf() && !isStandalone())` — il gate si
  mostra SOLO al primo avvio vergine e lì "Continua senza PC" (`enterStandalone`)
  è la via di ingresso. Anche questo flag ha un cookie-ponte `mh-standalone=1`
  (non segreto): enterStandalone lo scrive, isStandalone lo adotta se la
  storage della web app iOS è vuota, saveRemoteConf/exitStandalone/
  clearRemoteConf lo revocano. Uscita: Impostazioni → "Collega un PC" (`exitStandalone`)
  → torna il gate. `clearRemoteConf` (Scollega) rimuove la conf salvata
  (`mh-remote-conf`), i flag standalone/pick-profile E notifica `mh-pc-clear`
  al SW → gate vero (senza, al reload il pairing tornava attivo e un device
  revocato ricaricava all'infinito invece di mostrare il gate).
- **Profilo virtuale u1**: in standalone `myUserId()`=1 → code/cache/indice
  telefono stanno sotto `:u1`. La migrazione si regge sul marcatore DUREVOLE
  `mh-standalone-era` (settato da enterStandalone, NON tolto da exitStandalone):
  al primo `saveRemoteConf` con profilo ≠1, `migrateStandaloneData` rinomina
  TUTTE le chiavi `:u1`→`:u<id>` (regex `:u1(?=:|$)` — non matcha `:u10`; mai
  sovrascrivere chiavi esistenti) e `mh-was-online`='0' fa sì che il primo SSE
  connect valga come riconnessione (sawOffline) → drainPending spedisce subito
  like/ascolti/playlist/download accumulati. L'era si consuma a ogni
  saveRemoteConf. Se il profilo scelto è 1, niente da migrare (drain comunque).
- **isOnline su desktop**: `isOnline() = isRemote() ? (online && !!conf) : true`
  — su desktop l'api è in-process e DEVE restare true: call site non gated da
  isRemote (store.downloadToPhone, coverUrl) si romperebbero altrimenti.
- **Banner/offline UI**: `OfflineBanner` solo se `isRemote() && hasRemoteConf()`
  (in standalone non c'è nessuno da "ritrovare"). Toast deferred-action usano
  `resyncWhen()` = 'quando colleghi un PC' / 'alla riconnessione'; messaggi di
  fallimento usano `pcGone()` = 'senza PC' / 'PC offline'. Like offline
  sopravvivono al restart: `loadRemoteLikes` mergia `pendingLikesMap()`+
  `pendingLikeEntries()` anche a fetch fallita. Selftest: "Server PC" →
  'senza PC — modalità autonoma' invece di errore. ProfilesCard in standalone
  mostra nota (profili gestiti sul PC). Uscite di sicurezza: `enterStandalone`
  ripulisce SEMPRE conf+`mh-pick-profile` (un profilo eliminato non intrappola),
  e lo step `pickFail` (profilo sparito + PC morto) offre "Continua senza PC".
  Audit: `node scripts/audit-standalone.mjs` (24 check CDP: gate, app diretta,
  like persistente, migrazione chiavi + coda like :u1→:u5, resyncWhen).
- **Auto-update APK**: `update.ts` (store `useUpdate`) interroga TUTTE le
  sorgenti e vince il versionCode più alto: PC pairato (`/update/manifest.json`
  con token), feed pubblico (vedi sotto), e — se il PC pairato è giù — un
  qualsiasi PC MasterHype scoperto in LAN via UDP (route /update pubbliche,
  niente token). Check a boot+reconnect+ogni 6h (silenzioso: 'available' mostra
  UpdateCard, 'uptodate' no) e manuale da Impostazioni. Il manifest serve
  `/update/app.apk` (o `url`/`file` nel json): `servedManifest` ricalcola
  sha256+size dal FILE reale (il json non è trusted); `file` passa da
  Canary anti-degrado (`parseHealth` in ytparse.ts): la ricerca conta gli item
  grezzi con videoId estraibile — pagina piena + zero risultati raccolti =
  parser incompatibile col layout Innertube (non "nessun risultato"): si
  riprova col percorso generico e, se resta vuoto, `SearchResult.degraded`
  (la UI dichiara "ricerca in difficoltà" invece di un vuoto fasullo).
  Vale per PC (ytmusic.search) e telefono (directSearch).
  `basename()` (anti path-traversal). Il plugin nativo scarica su cacheDir in
  streaming (non RAM), verifica sha256 e rifiuta file tronchi/vuoti.
  **Pinning della firma** (`signatureMatches` in AppUpdatePlugin): l'APK deve
  condividere ≥1 certificato con l'app installata via `PackageManager.signingInfo`
  (GET_SIGNATURES legacy sotto API 33) — confronto su sha256 dei cert, la storia
  dei cert copre la key rotation. Verificato a download E a install (il file in
  cache può essere stato sostituito): firma diversa → file eliminato + reject —
  un falso PC LAN non può mostrare update fasulle né piantare un APK con altra
  chiave (Android lo rifiuterebbe comunque a install, ma DOPO card e note
  arbitrarie). `minSupportedCode` → update OBBLIGATORIO è onorato SOLO da
  sorgenti autenticate ('pc'/'public'), mai da 'lan'. `dismissUpdate` ricorda
  il versionCode ignorato (`mh-update-dismissed`); `installUpdate` ritorna
  'ok'|'permission'|'gone' — 'permission'
  arma un retry automatico al ritorno dalla pagina "installa app sconosciute"
  (visibilitychange, max 1 volta), 'gone' torna a 'available' e riscarica.
  Un check a download/ready in corso NON azzera lo stato; un errore NON fa
  sparire l'update (card 'error' con Riprova). Test E2E HTTP reale in
  tests/update-source.test.ts (manifest JSON, byte APK, 404, traversal).
- **Feed pubblico** (`src/shared/updateFeed.ts`): DEFAULT_UPDATE_FEED =
  GitHub Releases `musalova/oplay` → `releases/latest/download/` serve
  sempre gli asset della release più recente (latest.yml, Setup.exe+blockmap,
  app-update.json, APK — caricati da release.mjs con GH_TOKEN). Repo PUBBLICO
  obbligatorio (asset privati richiedono auth). `settings.updateUrl` =
  override manuale per feed alternativi (Impostazioni → Aggiornamenti, MAI
  accettato da remoto: `settings:set` lo filtra lato server). **Solo https**:
  `normalizeFeed`/`feedUrlAllowed` rifiutano `http://` su host non-loopback
  (un feed in chiaro è impersonabile da MITM — gli hash arriverebbero dalla
  stessa fonte; http resta solo per localhost/127.0.0.1/[::1], uso test).
  Un updateUrl salvato non fidato non disabilita gli update: `feedUrl()` ricade
  sul default GitHub. Il PC annuncia il feed effettivo in
  `/api/info.updateFeed` → il telefono lo memorizza (`FEED_KEY`, solo se
  fidato) e lo usa anche lontano dal PC / senza pairing. Override test:
  `mh-update-url` in localStorage (URL manifest completo, stesso vincolo).
  Il manifest può portare `ytClients` (array di nomi client Innertube):
  da sorgenti fidate ('pc'/'public', MAI 'lan') riordina la cascata di
  direct.ts senza release — hot-fix quando Google rompe un client. Fonte
  unica dell'ordine: `src/shared/yt-clients.json` (build-android lo copia
  nel manifest; l'asset pubblicato si può riordinare a mano sul release).
  Può portare anche `cloudRelay` (URL https del Worker): stesso meccanismo
  hot-fix, fonte `src/shared/cloud-relay.json`; mai fidarsi del valore da
  sorgente 'lan'.
- **Auto-update EXE** (`src/main/services/appUpdate.ts`, electron-updater):
  stesso feed (`latest.yml` + Setup.exe + .blockmap — il manifest è quello di
  electron-builder, sha512 verificato dalla libreria). Provider `generic`,
  autoDownload + autoInstallOnAppQuit (si installa all'uscita dal tray), check a
  boot+20s e ogni 6h, MAI in dev (`!app.isPackaged` → phase 'disabled' onesto) e
  MAI durante una masterizzazione (installAppUpdate rifiuta se isBurning).
  `app:updInstall` è desktop-only (allowlist remota: riavvia il PC-server).
  Stato broadcast via `app:updEvent` → `useDesktopUpdate` + UpdateCard
  ("Più tardi" = installazione silenziosa alla prossima uscita).
- **Dati locali standalone** (`renderer/src/localData.ts`): store per-profilo
  (`mh-local-*:u<id>`) per gusti, statistiche, recenti, diagnostica e backup del
  dispositivo — popolati dai segnali raccolti offline (like, play) e dai download
  sul telefono; usati dagli schermi quando `cached()` non ha copie dal PC.
- **File sul telefono** (`FilesPlugin.java`, app-locale): saveFile/openFile
  via Storage Access Framework → backup export/import e report diagnostici
  funzionano in standalone senza dialog nativi del PC (`renderer/src/files.ts`
  sceglie plugin nativo vs download browser vs dialog IPC).
- **Coda download PC persistente** (`downloader.ts`): i job queued/in-progress
  sopravvivono al riavvio dell'app (stato serializzato in userData, dedup per
  videoId, job stale/malformati scartati al load).
- **Dati preservati in update**: l'install è update-in-place (ACTION_VIEW +
  FileProvider, stesso applicationId) → Android conserva TUTTO: localStorage
  (conf, standalone flag, code pending, prefs), IndexedDB (download sul
  telefono), service worker. UNICO rischio di wipe: installare un APK firmato
  con chiave DIVERSA (Android rifiuta → serve disinstallazione = dati persi).
  `versionCode` +1 a build impedisce anche il downgrade (rifiutato da Android).
- **Firma APK (`keystore.properties`)**: la release è `assembleRelease` firmata
  da `android/keystore/masterhype-release.keystore` via `android/keystore.properties`
  (entrambi gitignored, NON committare). Il keystore contiene **la stessa chiave
  privata** del `~/.android/debug.keystore` originario (copiata + password/alias
  cambiati — la firma dipende solo dalla chiave) → update seamless dai vecchi
  debug-signed e niente `debuggable` nell'APK distribuito.
  ⚠️ **BACKUP OFF-REPO OBBLIGATORIO**: copiare `android/keystore/` +
  `android/keystore.properties` in un posto sicuro (USB/cloud cifrato). Perderli
  = ogni telefono deve disinstallare e perde IndexedDB/pairing/pref. Se su un
  nuovo PC mancano, `build-android.mjs` ricade su `assembleDebug` (warning
  stampato) — gli update su quella firma FALLISCONO sui telefoni esistenti.
- **Plugin nativo `AppUpdate`** (app-locale come MediaSession): `info` (versionCode
  dal PackageManager), `download` (HttpURLConnection su thread dedicato →
  cacheDir/mh-update.apk, eventi 'progress', verifica sha256 rifiutando file
  tronchi/mismatch — niente install di file corrotti), `install` (FileProvider →
  ACTION_VIEW vnd.android.package-archive; Android 8+ `canRequestPackageInstalls`
  → apre "installa app sconosciute" e risponde needsPermission → l'utente riprova).
  Permesso `REQUEST_INSTALL_PACKAGES` nel manifest; `cache-path` già in
  `file_paths.xml`. Registrato in MainActivity.
- **Build**: `build-android.mjs` auto-bump `versionCode` (+1 a build, è il
  comparatore dell'update) + allinea `versionName` a package.json + pubblica
  APK rinominato `MasterHype-Android.apk` + `app-update.json` in `release/` e
  `%APPDATA%/masterhype/apk` + `%APPDATA%/MasterHype/apk` (dev/installato).
  Serve JDK 21-23.

## Pairing telefono — tre percorsi, zero digitazione obbligatoria


- **Auto-scoperta UDP**: `src/main/discovery.ts` broadcasta `MH1|porta|hostname`
  su :48485 ogni 2.5s (255.255.255.255 + broadcast di ogni sottorete) finché
  `remoteEnabled`; il plugin nativo `DiscoveryPlugin.java` (DatagramSocket +
  MulticastLock — molti driver Wi-Fi filtrano i broadcast senza lock) notifica
  `found {host,port,name}` → ConnectGate mostra il PC trovato. Il pacchetto NON
  contiene il token (un annuncio falsificato porta solo a un handshake fallito).
- **Keep-awake** (`applyKeepAwake` in remote.ts): pref `keepAwake` (default ON,
  desktop-only in DESKTOP_ONLY_SETTINGS) → mentre il server remoto è attivo
  `powerSaveBlocker.start('prevent-app-suspension')` — OS+rete svegli, schermo
  libero di spegnersi (un server non ha bisogno del display). Rilasciato su
  stop/errore bind/toggle off. `powerMonitor.on('resume')` →
  `restartRemoteServer()`: socket HTTP e discovery UDP non sopravvivono al
  sonno e l'IP può cambiare; è la rete di sicurezza per sospensione forzata,
  batteria o keepAwake spento.
- **Finestra "Accoppia telefono"** (`src/main/pairing.ts`, puro/testato):
  `POST /pair` è l'UNICA route senza token; consegna `{t: token}` solo se la
  finestra è aperta (90s, da Impostazioni → Telefono o `pairing:open` via
  /api/call — admin-only da remoto: un device non può aprirla da solo per
  ri-legarsi). Il token consegnato è un DEVICE TOKEN fresco (mintato in
  remote.ts, user_id NULL) — NON il codice condiviso. Rate-limit
  2s/IP + max 5 consegne; ogni consegna broadcasta `pairing:used` → toast sul
  PC ("Pixel 8 collegato") = rilevamento pairing estraneo → "Rigenera" nella
  card rigenera il codice condiviso (scollega solo chi lo usa ancora — i
  device col proprio token si revocano singolarmente dalla lista in Impostazioni).
  Se la finestra è chiusa `/pair` risponde 403 e il gate riprova da solo ogni
  2.5s finché l'utente preme il bottone sul PC (max 3min).
- **QR in-app — codice MONOUSO**: il QR è `http://ip:porta/?pair=<code>` dove
  `code` è mintato da `pairing:code` (admin-only, `mintPairCode` in pairing.ts):
  TTL 5min, consumato al primo riscatto, max 3 in vita, solo in memoria. Una
  foto del QR non regala più la credenziale admin. Il telefono riscatta via
  `POST /pair {code}` → device token (finestra non serve: il codice È
  l'autorizzazione). Scansionato dalla fotocamera di sistema apre il browser:
  `redeemPairParam()` in main.tsx riscatta `?pair=` e porta alla scelta
  profilo. `?token=` legacy (codice condiviso) resta accettato da
  `parsePairPayload`/`loadConf` → upgrade immediato a device token.
  `parsePairPayload` accetta `?pair=`/`?p=` + `?token=`/`?t=` legacy —
  un QR arbitrario non può dirottare il pairing. Permesso CAMERA nel manifest;
  `BridgeWebChromeClient` di Capacitor 7 gestisce già onPermissionRequest →
  grant VIDEO_CAPTURE (niente codice Java custom per la camera).
- Manuale (host+codice) resta ripiegato in "Inserimento manuale" — fallback per
  reti con broadcast/AP-isolation (dove però anche /pair fallirebbe → il QR
  è lì per questo). Test: `tests/pairing.test.ts` (finestra, rate-limit,
  parse QR, /pair E2E http vero, broadcast UDP loopback reale).
- `isOnline`/`isStandalone`/migrazione `:u1→u<id>`: invariati — tutti i nuovi
  percorsi convergono su `finishPair` → `upgradeToDeviceToken` (il codice
  condiviso del QR/manuale diventa un device token; quello da /pair lo è già)
  → scelta profilo → `claimOnBase` (device:claim) → `saveRemoteConf` con il
  device token. La gestione dei device (lista, riassegna profilo, revoca) è la
  card DevicesList in Impostazioni → Telefono (desktop/admin).

**Cache scalette server-side (0.6.7+, NON regredire)**: `station_cache(user_id, station_id, tracks_json, generated_at)` in handlers.ts — l'apertura serve la cache all'istante (stale-while-revalidate: refresh in background oltre 45min); il rigenera serve la cache se è una generazione diversa (metà+ brani cambiati) e dopo OGNI risposta la cache si rigenera in background, restando sempre "una generazione avanti" rispetto a ciò che l'utente vede — se prev==cache per sempre, il rigenera rapido non scatta mai. Le generazioni in background sono serializzate per stazione dal guard `stationRefreshing`. MusicBrainz NON si attende mai in linea (1.1s/req serializzati × artisti di nicchia = il collo misurato della generazione): si riempie in background e la generazione successiva ne raccoglie i tag. Profiling: `node scripts/profile-station.mjs <genere>` con MH_AUDIT_TAGS per i marker `[station:*]` in recommend.ts.
