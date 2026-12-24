# OPLAY — Player, stream, download, copertine

> Parte delle note per agenti: indice in [`AGENTS.md`](../../AGENTS.md).
> Contenuto spostato verbatim da AGENTS.md nella riorganizzazione Fase 2.4
> (dicembre 2026): questa è la fonte unica per gli invarianti di quest'area.

## Stream YouTube — gating anti-bot (misurato dicembre 2026), la causa radice delle interruzioni


- **YouTube gatea sistematicamente i formati di qualità senza PoToken**: misurato
  col binario di produzione su video reali — itag 140/251/webm/18 TUTTI 403 a
  offset >0; i client android/ios/tv/web_creator non risolvono nemmeno più;
  web_embedded restituisce manifest HLS (tranello: il probe passa perché l'm3u8
  è un filetto di testo, ma `<audio>` non lo suona). Il gating ESCALA con il
  traffico per-IP: anche itag 139 (inizialmente libero) viene gated dopo raffiche
  di probe. Non è un bug di yt-dlp: è policy YouTube, e solo PoToken la aggira.
- **Cascata streamUrl**: quality (default/android/tv_embedded) → fallback
  degradato `-f 139/worstaudio[ext=m4a]/worstaudio` — la musica non si ferma mai,
  la qualità scende invece (telemetria `stream-degraded`, TTL cache breve 1h
  così a gating allentato si ritenta la qualità). MAI togliere la validazione
  ultimo-byte prima del caching: un URL gated in cache avvelena 5h di play.
- **Desktop direct-first (0.7.4+, RISOLTO — era il punto debole)**: la
  risoluzione è nel renderer anche su desktop (desktopElectron() in direct.ts,
  mhFetch diretto — MAI relay cloud: gli URL googlevideo sono IP-bound e devono
  uscire dall'IP del PC). Cascata playerSrc: file locale → diretta PoToken
  (~1s, non gated) → yt-dlp come fallback. Kill-switch operativo senza release:
  localStorage `mh-stream-via-pc` forza la cascata yt-dlp se YouTube rompesse
  la catena diretta. Validato con brano intero naturale 211/213s zero stalli
  (scripts/audit-stream-lifetime.mjs).
- **EPERM auto-update yt-dlp**: un exe in esecuzione su Windows non si
  sovrascrive ma SI rinomina — updater.ts sposta il vecchio in `.old` (ripulito
  al boot) e installa il nuovo; fallimento = retry dopo ~4h, non 24h.

## Download — catena diretta PoToken (0.7.7+), invarianti NON regredire


- **Architettura: risoluzione in renderer, byte in main**. La risoluzione URL
  avviene SEMPRE nel renderer del PC (direct.ts resolveDownloadUrl, stessa
  cascata Innertube+PoToken dello streaming, varianti `dlMode`: formati AAC/mp4
  preferiti) anche per i download accodati dal telefono — il main chiede via
  round-trip IPC (services/rendererResolve.ts, timeout) perché è lì che vive
  la macchina BotGuard. Il main scarica i byte da sé (downloader.ts
  downloadBytes): niente byte media dentro l'IPC.
- **Chunk paralleli 1MB × 4 connessioni con retry×3**: YouTube strozza OGNI
  connessione a poco più del bitrate di playback (~90s/brano misurato in
  stream singolo) — i range paralleli moltiplicano il throughput (misurato:
  2s di download per brano intero) e isolano le micro-disconnessioni
  ("terminated" a stream lungo): muore un chunk, non il file. Senza
  Accept-Ranges si ripiega su stream singolo con watchdog di stallo 45s.
- **Truncation = fallimento, mai file corto in libreria**: content-length
  verificato a fine download; un MP3 tronco silenzioso è peggio di un errore
  visibile. Fallback yt-dlp cascata intatto e automatico a diretto fallito —
  MAI rimuoverlo: è la rete di sicurezza quando YouTube muove il gating.
- **Post-processing identico per entrambi i percorsi** (ffmpeg MP3 320k,
  cover embed, ReplayGain, loudness, registrazione libreria): la divergenza è
  solo nel trasporto byte.
- Audit: `node scripts/audit-download.mjs` — ERMETICO (libraryDir deviato in
  temp dir, mai toccare la libreria reale), verifica completamento + percorso
  diretto vs fallback + tag/durata/dimensione. 6 check.

## ffmpeg on-demand (0.7.8+) — invarianti, NON regredire


- **ffmpeg/ffprobe NON sono più nell'installer** — erano ~170MB compressi dei
  271MB (build FULL gyan.dev con CUDA/whisper/DVD-nav mai usati) e venivano
  riscaricati a OGNI auto-update pur cambiando una volta l'anno. Ora:
  provisioning una tantum in userData/bin (services/ffmpegProvision.ts) dal
  payload `tools-ffmpeg-v1` su GitHub Releases — binari essentials compressi
  brotli (29.5+29.4MB, ~4s su connessione decente), **sha256 del DEcompresso
  pinnato nel codice** (rifiutare sempre payload con hash diverso: è il pegno
  supply-chain, come SHA2-256SUMS di yt-dlp).
- **Risoluzione path userData-first** (downloader.ts userBin): userData/bin →
  bundled (installazioni pre-0.7.8 non migrate) → PATH. I tronchi <1MB non
  contano come binari. `--ffmpeg-location` di yt-dlp segue automaticamente.
- **Perché l'offline-first non è violato**: l'unico uso HARD di ffmpeg è la
  conversione dei download — che richiedono rete per definizione, quindi il
  provisioning può sempre avvenire quando serve. Loudness stream e probeAudio
  degradano in silenzio (nessuna normalizzazione/tag import, nessun errore)
  com'era già quando ffmpeg mancava. Unico edge reale: CD burning offline su
  installazione mai online — errore parlante ("serve una connessione una
  tantum"). Il provisioning NON è gateato su autoUpdateTools: è consegna di
  un componente dell'app, non un update di freschezza (ffmpeg non si
  auto-aggiorna affatto — republish manuale con scripts/publish-ffmpeg-tools.mjs).
- **electron-builder.yml esclude ffmpeg.exe/ffprobe.exe** dal pacchetto ma i
  file restano in resources/bin per il dev — MAI rimetterli nell'installer,
  è la regressione intera.
- Rename EPERM-safe + pulizia .old al boot, come yt-dlp.

## Player/ricerca — trappole risolte in review critica (non reintrodurle)


- **Crossfade vs repeat 'one'**: il fade di coda (onTime, ultimi 6s) chiama
  `playAt(ni)` → con repeat='one' la ripetizione spariva di soppiatto.
  Regola: `repeat==='one'` MAI avvia crossfade in onTime (onEnded riparte da 0).
- **Repeat 'all' con coda di UN solo brano**: `pickNextIndex` torna
  `queueIndex`; un `play()` normale non ri-innesca gli effect perché il
  videoId è immutato e l'audio resta muto in fondo allo stream. `store.next`
  emette `mh-media-restart` (senza ricostruire lo stato player) e PlayerBar lo
  consuma come seek 0 + play sull'elemento attivo — regressione in
  `tests/repeat-restart.test.ts` e `scripts/audit-ghost-play.mjs` (fase F).
- **MediaSession/notifica stale**: `stopSession()` DEVE essere chiamato quando
  `player.current` diventa undefined (PlayerBar effect su [videoId,playing]) —
  senza di essa la notifica/lockscreen Android resta appesa al brano morto.
  Anche `navigator.mediaSession.metadata = null` a coda svuotata.
- **Search debounce**: `lastQ.current` si aggiorna DENTRO `doSearch` — se lo
  settano i caller (cronologia/top-artist chips) uno si dimentica e il debounce
  ri-spara la fetch a 450ms. TopResult 'song' NON è detto sia in res.songs
  (dedup YT): `openTop` ha un TrackRef sintetico di fallback — senza, il tap
  su "Risultato principale" non faceva nulla.
- **Pattern touch**: `opacity-0 group-hover:opacity-100` lascia i bottoni
  INVISIBILI MA TAPPABILI su mobile (coda in NowPlaying, dismiss in
  Downloads) → su azioni reali aggiungere sempre
  `max-md:opacity-100` (o l'intero pannello `max-md:hidden` di proposito).
- **Onestà messaggi standalone**: un catch di `addDownload`/`importFiles` scatta
  SOLO a PC vivo (offline non rilancia — accoda) → il toast non può dare la
  colpa al PC. Toast bulk ("avviati"/"in preparazione") devono distinguere
  job reali da `pending-*` accodati e non navigare a schermate vuote.
- **Unhandled rejection sweep**: ogni `api().*().then(setX)` vuole il `.catch`
  (a PC morto le call rifiutano); anche nei boundary (diag.report) e nel
  drag&drop import.
- **Coda in pausa = nessun avanzamento**: gli errori di load (`onErr`,
  watchdog, `.catch` di `srcOf`) mentre `player.playing` è false NON chiamano
  `next()` — `next()→play()` accenderebbe `playing` da solo (bug "ghost play":
  coda ripristinata al boot svuotata a colpi di toast). `errOrSkip` e i catch
  marcano `loadFailedVid` + un solo toast; un Play esplicito ri-innesca il
  load via `retry` nell'effect `player.playing`. Gli skip armati a 800ms
  ri-controllano `playing && videoId` prima di `next()` (una pausa dell'utente
  nella finestra annulla lo skip e marca il retry). E `a.play()` NON si
  restituisce al `.then` di `srcOf`: il suo rifiuto ricadrebbe nel `.catch`
  contando due volte lo stesso errore — il canale unico è l'evento `error`
  dell'elemento. Audit: `node scripts/audit-ghost-play.mjs` (15 check CDP).
- **Autoplay recovery senza ghost-play**: `primeAudioUnlock` non tocca mai
  `audio.volume` (il WAV priming è silenzio digitale esatto; volume=0/reset a 1
  poteva sovrascrivere il volume utente nella race WiFi veloce). `resilientPlay`
  arma il retry solo col token dello stream tentato + `shouldRetry`: una pausa,
  un cambio traccia o uno src/videoId diverso nel frattempo annullano il retry.
  MAI tornare a un retry blind al primo pointerdown.

## Audio su iPhone/iPad (0.7.0+) — invarianti, NON regredire


iOS Safari/WebKit ha regole proprie misurate sul campo; ogni regressione qui
lascia la web app (Safari o PWA Home-screen) muta o bloccata:

- **UN solo <audio> attivo alla volta**: il play() di un secondo elemento
  interrompe il primo. Su `isAppleMobile()` `primeAudioUnlock` prima SOLO
  `els[0]` e `xfAllowed()` è false — il crossfade a due elementi è vietato:
  tutta la riproduzione resta sull'elemento sbloccato (cambi automatici,
  radio infinita, lockscreen inclusi). Inoltre `HTMLAudioElement.volume` è
  READ-ONLY su iOS: i ramp di volume non farebbero nulla e il muto passa
  SOLO da `element.muted` (mai `volume = 0`).
- **Gesti validi ≠ pointerdown**: su iOS Safari la user activation per
  `<audio>.play()` arriva da touchend/click/keydown — un `pointerdown`
  restituisce ancora NotAllowedError. `resilientPlay` ascolta TUTTI e 4 gli
  eventi in capture SENZA `{ once: true }`: se pointerdown fallisce i listener
  restano armati e il touchend/click dello stesso tap avvia la musica.
  `{ once: true }` sul pointerdown era il bug "muto per sempre".
- **Resume nel gesto, non nel useEffect**: in ripresa da pausa il `play()`
  deve partire SINCRONO nel tap (`primeAudioUnlock({ resume: true })` in
  store.toggle/next) — React post-paint perde la user activation.
  `targetVid` permette di primare anche un elemento con vid diverso
  (coda ripristinata al boot, cambio traccia): la vecchia guardia
  `if (a.dataset.vid) continue` saltava lo sblocco in quei casi.
- **Clip silenzioso isolato**: `isPrimingAudio()` marca il WAV da 60ms di
  sblocco; TUTTI gli handler di PlayerBar (time/ended/error/stalled/
  loadedmetadata + la guardia "già caricato" del load) lo ignorano — i suoi
  eventi non sono il brano vero (durata 0.06s falsava la seekbar, l'ended
  saltava tracce, la guardia vid+src lasciava muto il primo brano).
- **AudioContext suspended/interrupted = silenzio totale con EQ**: su iOS
  un AudioContext creato in useEffect parte suspended (e va in interrupted
  dopo lockscreen/chiamata); MediaElementAudioSourceNode dirotta l'audio nel
  grafo muto PER SEMPRE. `eqResume()` va chiamato dentro ogni gesto utente
  (primeAudioUnlock/resilientPlay); `eqDisarm()` se eqCanRoute() è false.
- **Codec: AAC in MP4 sempre prima**: `rankAudioFormats` (direct.ts) filtra
  via `canPlayType` (webm/opus NON esiste su iOS) e mette `mp4a` davanti a
  ec-3/opus-in-mp4 anche a bitrate più basso. La probe anti-gating poi
  valida l'URL — ma il formato scelto deve essere decodificabile.
- **MIME esatti, mai octet-stream**: AVFoundation rifiuta
  `application/octet-stream` anche se i byte sono MP3/MP4 validi e con
  `X-Content-Type-Options: nosniff` un `.m4a` servito `audio/mpeg` viene
  scartato. sw.js `servePhoneAudio` sniffa i magic bytes quando blob.type è
  vuoto/octet-stream; `/media/audio/N` del PC usa `audioMimeForPath`
  (mediaMime.ts) per estensione. Entrambi gestiscono HEAD (corpo nullo,
  stessi header 200/206 — Safari sonda così prima dello stream).
- Regressioni coperte: `tests/audio-unlock.test.ts` (gesti, priming, single
  element, resume) + `tests/iphone-audio.test.ts` (rank formati, eqResume/
  Disarm, MIME, sniffing sw).
- **`row-cv` = contain:paint**: `content-visibility:auto` su `.track-row`
  taglia OGNI figlio che eccede i 60px della riga — anche `position:fixed`
  (il containment crea il containing block). Il menu ⋮ di TrackRow vive in un
  `createPortal` su `document.body` ancorato al rect del pulsante (flip in su
  vicino al bordo basso, overlay z-80 per il click fuori, chiusura su
  scroll/resize/Esc). MAI riportare dropdown/popover dentro `.row-cv`.
- **`loadPref` vs 'null' letterale**: `JSON.parse('null')` ritorna null e i
  consumer crashano (`mh-pref-player.shuffle` → boot rotto) o leggono male
  (`mh-pref-volume` → `Number(null)`=0 → muto). loadPref ricade sul fallback:
  una chiave con 'null' NON è un valore valido, non reintrodurre il pass-through.

## Copertine — invarianti risoluzione (0.7.2+, NON regredire)


- **Il placeholder YouTube 120×90 (misurato live, NON regredire)**: per le qualità
  mancanti (`maxresdefault` assente) YouTube NON risponde 404 ma 200 col placeholder
  grigio **sempre 120×90** — lo status HTTP non prova nulla, le dimensioni naturali sì.
  Ogni consumatore hi-res deve riconoscerlo: `CoverImg` (onLoad/cache-hit), il preload
  hero in Home, `coverProbe.probeImage` e `coverFetch.jpegSize` lato main.
- **Escalation centralizzata in `src/renderer/src/coverChain.ts` (`buildChain`)**:
  la catena ordinata è maxres → mq → hq → default per ytimg, w1080 → src per
  googleusercontent (parametro `w###-h###` server-side). Ordine qualità misurato:
  mq 16:9 pulito SEMPRE prima di hq/sd che sono 4:3 **letterboxati** — le bande nere
  finirebbero nel crop quadrato `object-cover`. MAI invertire mq/hq, MAI usare
  sddefault come fallback (stesso problema bande). `large=false` (righe ≤64px):
  niente escalation, mq basta (180² crop ≥ 3x DPI) e le liste restano veloci.
  `large=true` solo su superfici ≥112px CSS: NowPlaying, poster Shelf/Search,
  avatar artista, hero.
- **Cover telefono sempre prima di tutto** nella catena (IndexedDB: offline e PC
  spento); videoId con prefisso sorgente (`local:`/`audius:`) MAI escalati — l'arte
  importata dall'utente vince su qualsiasi thumbnail YouTube.
- **`coverProbe.resolveLargeArt`** per le superfici non-DOM (MediaSession
  lockscreen/overlay Windows, notifica nativa Android, albero Android Auto): sonda
  Image con cache+dedup in-flight per videoId (la disponibilità del maxres è una
  proprietà stabile del video). `cachedLargeArt` è la lettura sincrona per i
  contesti non-awaitabili (pushMs, artOf). Anche la cache negativa (placeholder)
  va conservata — mai ri-sondare lo stesso videoId.
- **Downloader PC (`coverFetch.fetchBestCover`)**: l'embed MP3 usa la stessa
  escalation con validazione `jpegSize` (parser SOF puro) — scarta placeholder e
  payload non-JPEG. La copertina embeddata resta nel file per sempre: lockscreen,
  autoradio e import CD ereditano la risoluzione. I download telefono (store.ts)
  riusano `resolveLargeArt`: la sonda è cachata, costo zero se il brano è già stato
  in riproduzione.
- Verifica: `node scripts/audit-covers.mjs` — misura URL e dimensioni naturali
  reali delle copertine renderizzate (maxres ≥640px sulle grandi, mq sulle righe)
  + screenshot. Test: `tests/cover-chain|cover-fetch|cover-probe.test.ts`.
