# OPLAY — Statistiche, stazioni e motore gusti

> Parte delle note per agenti: indice in [`AGENTS.md`](../../AGENTS.md).
> Contenuto spostato verbatim da AGENTS.md nella riorganizzazione Fase 2.4
> (dicembre 2026): questa è la fonte unica per gli invarianti di quest'area.

## Statistiche d'ascolto (0.5.28+)


- `library.listenStatsWindow(u, days, shift)` = aggregazione interna su finestra
  [end−days, end); `listenStats` (retrocompat) e `listenStatsCompared` (+
  prevMinutes/prevPlays della finestra precedente equivalente, handler
  `lib:listen-stats`) la wrappano. Regole da NON regredire: contano SOLO
  complete(1)/partial(0.5) — i 'play' sono avvii, non ascolti; i minuti sono i
  `played_s` reali; i brani si aggregano per `trackBaseKey` (Live/Remaster si
  sommano); genere da events.genre con fallback tracks.genre via track_id;
  scoping user_id sempre. days=0 = da sempre (nessun confronto precedente).
  Renderer: StatsView (overlay dalla riga statistiche della Home). Test:
  tests/listen-stats.test.ts.
- **Statistiche offline-first (0.5.29+, NON regredire)**: ogni gesto
  listen/skip/like passa dagli hook di store.ts in `localStatsLog.ts` —
  log a rotazione per-utente `mh-statslog:u<id>` (FIFO cap 1200, voci
  compatte). Offline, remoteApi.listenStats aggrega il log con la STESSA
  semantica del PC (listenClass applicata all'aggregazione: il log conserva
  il rapporto grezzo playedS/durationS — mai pre-classificare all'append)
  e lo fonde via `mergeStats` con la snapshot per-finestra
  `mh-listenstats-snap:u<id>:<days>` ({at, stats}) scritta a ogni risposta
  online. Invariante anti-doppio-conteggio: nel merge entrano SOLO le voci
  del log con ts > snap.at (ciò che era già arrivato al PC non si ripete);
  la zona grigia (voci pre-snapshot non ancora drenate) si perde —
  sottostima accettata e documentata, MAI risolverla includendole (è un
  doppio conteggio certo). Offline il confronto prevMinutes/prevPlays si
  scarta (non componibile) e il risultato porta `partial: true` — la UI lo
  dichiara. Parità test: tests/local-stats-log.test.ts.
- `directWarmup()` (direct.ts): al boot in standalone precarica il chunk
  youtubei.js — solo il codice, la sessione Innertube resta pigra (costa
  richieste vere). Non chiamarla in remoto pairato: 4G è prezioso.

## Pipeline stazioni — contratto stadi (P1.5, NON regredire)


- `stationQuery` è la pipeline in stadi: raccolta (semi tag + query + tilt in
  parallelo) → filtro junk/prev → preScore → lookup tag + genreGate → score →
  refill correlati (se freschi < 34) → veto primario iTunes → risoluzione a
  ondate → assemblaggio (cap 3/artista, round-robin, windowShuffle, flowOrder).
- **La matematica di scoring è PURA in `stationScore.ts`** (preScoreCand/
  scoreCand): niente rete/DB/stato, jitter iniettato. Scala documentata lì —
  ritoccare un peso senza aggiornare tests/station-score.test.ts fallisce la
  suite. MAI reintrodurre la formula inline in recommend.ts.
- **Varianza ambientale degli audit stazioni**: gli audit colpiscono rete
  live — quando la risoluzione videoId degrada (misurato: 12-15s/brano invece
  di 0.5-2s sotto rate-limit YouTube dopo giornate di audit intensivi) le
  scalette escono corte e l'audit fallisce a raffica (6/14) per poi tornare
  verde (14/15) a codice INVARIATO. Prima di sospettare una regressione:
  rilanciare, e leggere il funnel — se `raccolti` è alto ma `usabili` basso
  è meteo di rete, non scoring. L'audit è uno smoke test da interpretare,
  non un gate booleano.
- **Risoluzione SEMPRE a ondate con backfill** in ogni percorso di generazione
  (stationQuery E stationForYou): una sola infornata sotto stress perde pezzi
  e la scaletta esce corta — misurato in audit: per-te 7 brani invece di 32.
  La riserva si paga solo quando serve. Nuovi percorsi futuri: stesso pattern,
  mai una singola infornata.
- **Funnel unico**: con MH_AUDIT_TAGS=1 ogni generazione chiude con UNA riga
  `funnel raccolti=… → filtrati=… → scored=… (freschi=…) → refill+… → veto-…
  → usabili=… → scaletta=… in Ns` — l'attrito per stadio. La diagnosi di una
  regressione parte da lì: dove il numero crolla è lo stadio colpevole.

## Anno in musica (0.7.9+) — invarianti, NON regredire


- `library.yearReview(u, year)` = aggregazione anno SOLARE assoluto (non 365
  giorni mobili): stessa semantica listen-stats (complete 1/partial 0.5,
  minuti = played_s reali, baseKey) + narrativa (primo ascolto, giorno
  record, streak giorni consecutivi, scoperte = primo ascolto in assoluto
  nell'anno, personalità oraria, confronto anno precedente).
  `dataStartTs` = primo evento in assoluto: la UI dichiara la copertura
  parziale ("i tuoi dati partono da…") — MAI presentare come anno completo
  ciò che non lo è. Test: tests/year-review.test.ts.
- **Generi — il fallback iTunes è il layer che li rende vivi** (rottura
  sistemica trovata in produzione: 0/2430 eventi con genere, 0/112 track):
  gli eventi di streaming non portano genere; la catena è event.genre →
  tracks.genre via track_id → maggioranza per artista in libreria →
  **`artist_genres` iTunes** (cache persistente, 531+ artisti in produzione,
  alimentata dal motore stazioni — chiavi già normText). Senza l'ultimo
  strato la sezione è SEMPRE vuota: mai rimuoverlo. Il tagging al download
  usa la cascata `artistGenreTags` completa (Last.fm → iTunes → MusicBrainz)
  — la chiave Last.fm non è più il collo: in produzione è assente e il
  genere non nasceva MAI. `backfillTrackGenres()` al boot (+20s) riempie i
  track storici senza genere, quasi sempre in cache-hit.
- UI: `YearReview.tsx` overlay — ingressi: banner Home stagionale
  (15 dic–31 gen, chiusura ricordata per utente+anno in `mh-yr-dismissed`)
  + link permanente in StatsView (fuori stagione la feature resta
  raggiungibile). Card condivisibile `renderYearCard` in wrappedCard.ts —
  tipografica pura (zero drawImage: taint canvas impossibile per
  costruzione, NON aggiungere immagini esterne).
- **Qualità dati storici**: gli eventi pre-dicembre-2026 possono avere ts
  del DRAIN invece che del gesto (cluster di decine di completamenti allo
  stesso secondo — misurato 407 eventi/1178min in un'ora il 1/12, fisicamente
  impossibile). L'invariante timestamp ha risolto in produzione (dal 10/12
  zero cluster) ma la storia pre-fix non è ricostruibile: picco/streak/
  personalità di quel periodo restano approssimati. I TOTALI sono corretti.
  NON "riparare" redistribuendo: precisione fabbricata è peggio dell'aggregato onesto.
- Remote: `mh-yearreview:u<id>:<year>` cache per-anno — offline serve la
  copia o errore onesto (niente ricalcolo dal log locale: scelta deliberata,
  l'aggregazione annuale è troppo pesante per il telefono).

## Stazioni/radio — list-first (stile Spotify), MAI autoplay al click


- Le card delle stazioni NON avviano la riproduzione: `openStation(sel)` setta
  `store.stationSel` + nav('stations') → Stations.tsx mostra la scaletta
  (StationDetail) con Riproduci/Mescola/Rigenera. Il play è solo esplicito:
  `playStation(tracks)` o la singola riga (`TrackRow radio` prop → `play(...,true)`).
  `startStation`/`startRadio` restano per compat ma non vanno collegati a card.
- `stationSel` copre anche le radio dinamiche: `{kind:'radio', radioKind:'artist'|'genre', value}`.
  Search (radio artista) e Home (poster + quick tile) usano `openStation`, mai play diretto.

### Motore stazioni — invarianti misurati in produzione (dicembre 2026), NON regredire

- **MusicBrainz non si attende MAI in linea interattiva**: `mbSecondChance` usa
  `mbTagsOffline` (cache + warm in background). Attendere `mbArtistTags` in serie
  (1 req/1.1s) costava 10-20s a generazione, due volte col refill — misurato:
  generazione 36s → 3.5s dopo il fix. La prima generazione è leggermente più
  corta, le successive raccolgono i tag cachati.
- **Mai usare Deezer `/genre/{id}/artists`**: è regionalizzato e rotto — restituisce
  i top-streamed del paese a prescindere dal genere (misurato: Sfera Ebbasta e
  Michael Bublé come artisti "electro") e iniettava rap italiano nella stazione
  techno. Gli artisti del tag si derivano dalle tracce di `/chart/{id}/tracks`
  (endpoint sano). Test in clean-title.test.ts blocca il ritorno dell'endpoint.
- **Deadline stazione 38s** (handlers.ts): il client remoto budgetta 45s — una
  deadline più stretta serviva la scaletta IDENTICA mentre la generazione era a
  metà (rotazione zero misurata in audit). Il meccanismo di rotazione: apertura =
  cache istantanea + refresh in background con esclusioni server-side
  (`stationHist.ts`: la storia delle scalette servite guida le rigenerazioni);
  rigenera = cache-swap istantaneo se diversa ≥50%, altrimenti live con deadline.
  Verificato end-to-end: rotazione 100% quando il background completa.
- **Profondità pool stazioni (0.7.5, NON regredire)**: il pool raccolto DEVE
  restare molto più grande della scaletta (20 posti), altrimenti il riciclo
  degli stessi brani è matematico a prescindere dalla memoria — misurato: pool
  14-17 → gen3 già 16/16 ripetizioni ("stesse canzoni in scaletta diversa").
  Leve misurate: refill correlati scatta a scored<40 (a <14 non scattava MAI
  su pool 14-17 — bug di confine); 3 top per artista seme (deezerArtistTop ne
  rende 15 in una chiamata — prenderne 2 buttava profondità gratis); tagtracks
  16-20 su 40 chart; catalogo Deezer cachato PER ID GENERE (techno+electronic
  → stessa chart: il secondo fetch al rate-limit tornava vuoto e i semi
  sparivano); risoluzione a ondate con backfill (una sola infornata da 30
  perdeva pezzi tra risoluzioni fallite/dedup/filtro durate → scalette 12-15);
  jitter 0.55 sullo score finale (pool deterministico → stessa classifica a
  ogni generazione: il rimescolo dentro le bande di qualità varia i
  sottoinsiemi senza invertire merito); i candidati seen restano SEMPRE in
  coda marcati (mai sopra i freschi) — buttarli via quando i freschi
  "bastavano" lasciava le scalette corte dopo le perdite di risoluzione.
  **Decenni: MAI semi da catalogo** — i tag era non esistono come generi
  Deezer e l'alias ripiega sulla chart pop attuale (misurato: Tate McRae e
  Mariah Carey natalizia semi della stazione Anni 80, e il refill espandeva
  pop moderno); i decenni vivono di query era-corrette + altQueries.
  **altQueries** (types.ts): le stazioni senza genere avevano UNA query —
  stesso scaglione deterministico di risultati a ogni generazione.
  Regressione coperta da `node scripts/audit-station-recycle.mjs <id>`:
  5 rigenerazioni consecutive, FAIL se il riutilizzo cumulativo supera 50%.
- **Rotazione rigenera — invarianti 0.7.6 (NON regredire)**: quattro pezzi
  cooperano e toglierne uno riapre il riciclo misurato (jazz: overlap 13-17/20
  tra rigenerazioni consecutive).
  1. **Confronto cache-swap per baseKey, MAI per videoId**: la stessa canzone
     ririsolta da un upload diverso NON è un cambiamento — col confronto esatto
     una generazione rinata dagli stessi brani ma ririsolta superava la soglia
     "metà cambiati" e l'utente riceveva canzoni identiche. È stato il pezzo
     decisivo: con epoca+memoria già in piedi il riciclo restava proprio per
     questo buco.
  2. **Epoca anti-race** (handlers.ts): la generazione in background fotografa
     l'epoca della stazione alla partenza; se al termine è cambiata (una servita
     è avvenuta nel frattempo) la scaletta è nata da esclusioni vecchie e va
     BUTTATA, non scritta — riscriverla ricicla brani garantito. Il rilancio
     converge perché fotografa la memoria aggiornata.
  3. **STATION_HIST_CAP 160**: a 80 i brani della prima scaletta cadevano fuori
     memoria al 4° rigenera rapido e — essendo spesso i migliori del pool
     deterministico — rientravano in testa dominanti. Su cataloghi di nicchia
     finiti il riciclo resta possibile per costruzione, ma la distanza di
     ritorno deve superare l'uso reale.
  4. **Mai cache negativa sulle fonti Deezer** (sources.ts): Deezer risponde
     HTTP 200 ANCHE agli errori con corpo `{"error":{"message":"Quota limit
     exceeded",...}}` — `j()` riconosce il corpo errore e torna null (senza
     questo i fallimenti erano invisibili). Un fetch fallito NON si cacha: né
     la mappa generi (promise di sessione auto-invalidante), né le chart per
     genere — un singolo rate-limit transitorio altrimenti azzera TUTTI i
     semi tag per l'intera sessione (misurato: seed-tag rock/jazz a zero in
     ogni generazione dopo la prima caduta). Effetto collaterale positivo:
     le chiavi Last.fm invalide ora falliscono correttamente il test
     (prima il corpo errore truthy le faceva passare).
  Diagnostica permanente dietro `MH_AUDIT_TAGS=1`: `[serve]`/`[bg-gen]`/
  `[cache-write]` in handlers, funnel `[station:*]`/`[prev]`/`[net]`/
  `[catalogo]` nel motore — audit futuri non devono re-instrumentare.
- **Re-filtro junk post-risoluzione**: i semi Deezer/Last.fm entrano senza durata —
  solo dopo resolveVideoIds la durata è nota e junkTrack può valutare DJ set/
  compilation/mixtape (>25min + cue testuali). Senza il re-filtro le scalette
  contenevano mix da un'ora (osservato nella cache reale).
- **Dedup lasco** `trackLooseKey` (primary artist + titolo base): le collaborazioni
  ("Prospa" vs "Prospa, Cloonee, Sybil") sono lo stesso brano ai fini della rotazione.
- Quick tile Home con `autoId` → `openAutoList(id)` → nav('playlists') +
  `store.autoOpen` consumato da Playlists.tsx (lista autogenerata, no autoplay).
- Freschezza scalette: `stationFilter`/`candOk` (recommend.ts) escludono i ~30
  brani suonati di recente e quelli a saldo negativo, entrambi su titolo BASE
  (un remaster non aggira uno skip); le scalette sono ordinate a finestre
  mescolate (`windowShuffle`) → ogni apertura/Rigenera propone una scaletta
  diversa senza perdere il ranking.
- Motore v2 (recommend.ts): `TasteCtx` = UNO snapshot dei gusti per generazione
  (pesi artista × contesto orario, tag/generi, blocchi a PAROLE INTERE — "X"
  blocca "X feat. Y"/"Lorenzo X" ma MAI sottostringhe: "nas" non copre
  "anastacia", "max pezzali" non copre "max"; soglia `artistWeightBlocked` =
  w < -1: UNO skip non blocca, serve hide/unlike o ≥2 segnali negativi —
  stessa regola in offlineRec, helper condivisi in shared/taste.ts),
  affinità per brano). Pipeline: candidati multi-fonte → scoring
  → SOLO i top risolvono videoId via `vid_cache` (DB, TTL 14gg / 2gg per le
  negative — SOLO miss da ricerca completata: timeout/errori sono esito ignoto
  e non si scrivono, altrimenti il throttling YT seppellisce brani validi per
  48 ore) → interlaccio round-robin per artista. `stationForYou` ranka i
  simili da co-ascolti + Deezer + Last.fm; `radioForArtist` tiene ~1/3 di seed
  DISTRIBUITO; `radioForGenre` boosta gli artisti del tag già nei gusti;
  `stationNovita` usa rank chart + tag/co-occorrenze (funziona anche senza
  chiave Last.fm); le stazioni generiche hanno un "tilt" (`STATION_TAGS`):
  artisti del profilo coerenti col tema entrano in scaletta. **Fedeltà genere**
  (bug "preferiti d'altro genere nella stazione jazz"): il tilt sulle stazioni
  con `def.genre` richiede ≥2 tag collimanti (`wantHits`, match normalizzato +
  substring "italian trap"↔"trap" — i tag Last.fm non sono uniformi), e il gate
  condiviso `genreGate` (recommend.ts — USATO da stationQuery E finalizeRadio
  per le radio di genere) filtra TUTTE le fonti, `tag`/`tagtracks` compresi:
  il catalogo Deezer per-genere è un ombrello ('electro' copre techno/dnb,
  'rock' in Italia include il rap dei chart locali — verificato dal vivo:
  Tinashe/Charli/Sfera leakavano via seed Deezer). Regole del gate di genere:
  **primario iTunes = verdetto autorevole** con match STRICT (`wantHitsStrict`
  — 'pop' primario non copre 'italian pop'); primario fuori tema = veto
  irrevocabile (`hardOut`, non rientra nemmeno col pool tirato); senza
  primario serve prova specifica (tag NON-ombrello, `UMBRELLA_TAGS`) o nuvola
  concorde ≥2 prove; `mbSecondChance` salva i drop-bound via MusicBrainz
  (Vasco iTunes='Rock' → MB 'italian'). Post-score c'è il **veto di confine**:
  i candidati in zona-scaletta ancora senza classificazione pagano un lookup
  primario a budget ~8s (i correlati di coda con primario pop non entrano).
  `stationContinue` usa lo stesso `wantHits` per l'ancora — il match esatto
  lasciava derivare le radio di genere a ogni continuazione — e chiede i tag di
  TUTTI i candidati fresh (`fresh.length`): un cap più corto penalizzava
  sistematicamente gli artisti in coda all'upNext. `onboardArtists` parallelizza
  i lookup iTunes col pool `mapLimit` (curated/junk bypassati, ordine stabile). Le stazioni con
  `StationDef.genre` (gruppi `genere`/`sottogenere` — trap, grunge, bossa nova,
  jazz…) seminano il pool da `lastfmTagTopArtists`/`lastfmTagTopTracks` del tag
  + top Deezer dei migliori + query doppia "<g> hits" + "<g> music": la sola
  query YT "<genere> hits" restituiva hit fuori tema. **Rigenera (`prev`)**:
  i `prev` viaggiano da UI → IPC/remote → motore; `applyPrevCands` marca i
  visti `c.seen` e li confina in coda (`freshFirst`) — MAI riammetterli a
  pieno score né dropparli tutti: la soglia di riammissione segue il TARGET
  di output (stazioni 18-20, radio 26), sotto soglia restano come riempitivo.
  Pool tirato → refill da correlati dei sopravvissuti al gate (upNext top
  risolti + `deezerRelatedArtists` → top) in stazioni E radio di genere.
  Offline `offlineStation`
  usa `genrePool` (propri brani del genere + upNext + query curata) — semi
  upNext = brani/risultati DEL genere, mai like generici.
  **Coerenza e scelta (passaggio dicembre 2026, NON regredire)**:
  · rank nei punteggi normalizzato /50 clampato — la seconda query YT
    (rank 30-49) non finisce MAI sottozero (con /30 veniva affossata);
  · bonus accordo multi-fonte (`min(1,(sources.size-1)/2)`) in stazioni,
    radio e novità: un brano proposto da grafi indipendenti è corroborato;
  · radio d'artista: i tag del seed (un lookup, cachato) guidano un termine
    di coerenza in finalizeRadio — l'affine coerente col genere del seed
    batte il derivato del grafo Deezer/Last.fm anche se proposto più in alto;
  · `themeAnchorDelta` (shared/taste.ts) gradua l'ancora anti-deriva di
    `stationContinue`: strict per radio/stazioni di genere (classificato
    fuori tema −0.9, non classificato −0.15), lenient per mood/personali
    (−0.35 storico). Le radio d'artista ereditano il genere del seed come
    ancora strict;
  · `flowOrder` (shared/taste.ts, parità telefono in offlineRec): sequenza
    coerente della scaletta — entro finestre di 4 i brani vicini condividono
    genere quando possibile (`tagOverlap`, coppie di soli ombrelli scontate),
    primo brano fisso, multiset identico, mai stesso artista adiacente se
    c'è alternativa, IDENTITÀ senza tag noti. Applicata su per-te, stazioni,
    radio, novità e mix (offline: nel funnel `playable`/`offlineContinue`).
    `UMBRELLA_TAGS` vive SOLO in shared/taste.ts.
  Test: tests/flow-order.test.ts (primitive reali) + tests/radio-coherence.test.ts
  (integrazione motore mockata, anti-flake con finestre da 8 tracce).
- **Motore dei generi (passaggio dicembre 2026, NON regredire)**:
  · **Chiave canonica `genreKey` (shared/taste.ts)**: le fonti chiamano lo
    stesso genere in modi diversi (iTunes 'Hip-Hop/Rap' e 'Hip-Hop', Last.fm
    'hip hop', MB 'rap') — senza canonizzazione il gusto si frammentava su
    chiavi che non si incontravano (misurato: tre righe separate per lo
    stesso genere). Solo sinonimi veri nella tabella: i sottogeneri (trap,
    deep house) restano sé. `genreLabel` rende le sigle ('r&b','k-pop').
    Usata in lettura su gusti/gate/statistiche/chip, PC e telefono.
  · **Generi DERIVATI in lettura (`derivedGenreTaste`, library.ts — parità
    telefono `derivedGenreWeightsOffline`)**: lo spillover incrementale
    imparava solo se il genere era noto nell'istante del gesto — mesi di
    ascolti a cache fredda non arrivavano MAI ai generi (misurato: 1176
    artisti, 1 riga genere). In lettura si ricalcola peso-artista-decaduto
    × TAG_SPILL sui generi noti OGGI (cache `artist_genres`/`artist_tags`/
    ID3 — MAI rete, memo 60s) e il derivato SOSTITUISCE il registrato sulla
    stessa chiave (sommarli conterebbe due volte). I negativi sottraggono.
    iTunes+MB si COMPLETANO nella conoscenza (primario + scena/nazionalità).
  · **Lookup cataloghi: solo match ESATTO** (`pickArtistMatch`) — il ripiego
    "primo risultato" assegnava generi di omonimi per sempre (misurato:
    techno 'george reynold' → 'christianity'). **Crediti multipli**
    (`collabParts`): il catalogo conosce i singoli, non la coppia — il
    genere del primo artista vale per il credito, ma SOLO come ripiego
    dopo il fallimento del nome intero ('Earth, Wind & Fire' è una band).
  · **`isJunkTag` (shared/taste.ts)**: il wiki MB manda spazzatura misurata
    ('amici 23' — talent show, 'cd', 'tracks', titoli di brani): filtrata
    ALLA SCRITTURA in cache e alla lettura dei gusti. MB si scrive ordinato
    per VOTI (count) e arricchito della nazionalità strutturata ('italian'
    per country=IT — la prova che iTunes non ha). Migrazione: la cache
    `artist_genres` pre-match-esatto è stata azzerata una volta — è cache
    per costruzione, torna corretta da sola (warming top-artisti nel
    backfill, 20s dopo boot).
  · **`artistGenreTags` è un'UNIONE di fonti, non la prima che risponde**:
    primario iTunes + nuvola Last.fm + tag MB (scena/nazionalità). Prima gli
    italiani erano indistinguibili dal pop mondiale ogni volta che il
    primario iTunes esisteva — il gate Italiana trovava Pausini solo per
    seconda chance. MB si scalda sempre in background a cache vuota (una
    fetch per artista, mai in linea interattiva).
  · **Gate di genere — `cloudProof`**: hit ESATTO su qualsiasi wanted
    (ombrello incluso: 'italian' nella nuvola È la prova per la stazione
    italiana) oppure specializzazione stretta di wanted NON-ombrello. Il
    match è per chiave canonica su ENTRAMBI i lati — 'k-pop'/'hip-hop/rap'
    grezzi non collimavano mai coi tag normalizzati. `artistHits` = prova
    di specificità, direzione sola (artista almeno specifico quanto il
    tema): la direzione inversa ('k pop' contiene 'pop') lasciava entrare
    tutto il pop generico nella stazione k-pop. Il veto di scena è
    `hardOut` quanto il primario: il ripiego "pool meno hardOut" altrimenti
    riammette proprio i peggiori (Bollywood in Italiana).
  · **Deezer `/genre` LOCALIZZA i nomi per paese**: gli alias inglesi non
    trovavano latin/african/asian/soundtrack in Italia — `DEEZER_GENRE_EN`
    inietta il nome inglese canonico per id stabile. Le chiavi alias si
    leggono normalizzate ('k-pop' col trattino non si trovava mai).
  · Chip generi UI: `topGenres` (offlineRec, fonte unica per
    Home/Stazioni/Playlist) — soglia RELATIVA al genere principale (3
    ascolti isolati non sono un "tuo genere") + dedup canonico.
    `wantTagsOf` (recommend.ts): la radio di un genere eredita il tema
    completo della stazione equivalente per chiave canonica (il chip
    'hip hop' trova la stazione 'hip-hop' con tutto il suo tema trap/rap).
  · **"Un segnale conta una volta sola"**: la derivazione SOSTITUISCE le
    righe registrate su ENTRAMBE le dimensioni (tag E genre) — la riga
    kind='genre' (spillover ID3) nasce dagli stessi gesti che la derivazione
    ricostruisce, quindi la chiave coperta sparisce dal registrato: resta
    solo ciò che la derivazione non può sapere. Senza, l'affinità contava la
    stessa chiave due volte (tagW×1.0 + genreW×0.6). Parità telefono:
    `genreTagWeights` cancella le stesse chiavi dal genreW locale.
    `tagsCollide` unisce anche gli alias canonici ('rnb' × 'R&B' collimano)
    — additivo per costruzione, mai restringente. La spazzatura è filtrata
    sia alla SCRITTURA (applyArtistSignal) sia in lettura: le righe legacy
    sporche restano nel db ma non pesano più. Voto ID3 di maggioranza per
    chiave canonica (librerie reali hanno tag inconsistenti file per file).
  Test: tests/genre-primitives.test.ts + tests/genre-derivation.test.ts +
  tests/genre-canon.test.ts — casi costruiti sui valori reali di produzione.
- **Timeout/latenza motore**: le API esterne hanno SEMPRE un budget — `j()`
  Deezer/Last.fm 12s, iTunes 10s via `itunesArtistGenre` (pool `itgSerialize`
  a 3 in volo — la coda seriale pura metteva 30+s sulle stazioni; il breaker
  persistente 4xx/10min copre il rate-limit), MusicBrainz 10s con pacing 1.1s,
  **fetch Innertube 15s** (custom `fetch` in `Innertube.create` — una search
  throttled pendeva minuti), `resolveVideoIds` ha `budgetMs` per-callsite +
  timeout 18s per-item. Regola: MAI una fetch senza `AbortSignal.timeout` nel
  motore, e ogni fan-out (lookup tag/prim/related/resolve) con cap numerico +
  deadline — un singolo stallo non deve sforare il timeout del client (45s
  rec:* sul telefono). **REGEX nel parsing = MAI quantificatori annidati**:
  `(?:[\w.]+[\s,/]*)+` in `cleanTitle` era backtracking catastrofico — un
  titolo YT con coda lunga/unicode congelava il MAIN in sync per minuti
  (ricerche e stazioni appese senza nessun errore, il bug "radio che non
  risponde"). Testare regex su titoli lunghi/unicode prima di metterle nel
  pipeline di parsing.
- **Nomi artista: MAI `norm()` come argomento delle API esterne**: `normText`
  ("AC/DC"→"acdc", "P!nk"→"pnk", "blink-182"→"blink182") serve SOLO a chiavi
  e confronti interni (pesi, dedup, blocchi) — passata a `lastfmArtistTags`/
  `lastfmSimilarArtists`/`deezerArtistTop`/`deezerRelatedArtists` fallisce i
  lookup o trova omonimi. `artistTagsOf` (recommend.ts) prende in INGRESSO i
  nomi originali e chiava l'output per norm; `artist_cooc`/`taste_profile`
  sono in forma norm → `artistRawNames(u)` (engine) recupera il nome reale da
  events/tracks. `deezerSearchArtist` non prende più `data[0]` cieco:
  `pickDeezerArtist` preferisce match norm esatto, poi substring, a parità
  `nb_fan` ("Nirvana" non risolve più in "Nirvana (UK)"). Test:
  `tests/artist-api-names.test.ts`.
- **Mai 'Sconosciuto' in scaletta**: `addCand` e `stationFilterCtx`
  (recommend.ts) e `tasteOrder` (offlineRec.ts) scartano candidati con artista
  `norm()==='sconosciuto'` — una riga senza artista reale appare rotta.
  In `ytparse.toTrack`, quando il byline manca, `splitTitleArtist` recupera
  "Artista - Titolo" dal titolo video (guard su lato artista ≤45ch non-metadato
  e lato titolo che non sia suffisso di versione: "- Remastered"/"- Live"
  NON si splittano) e i byline "- Topic" vengono strippati — test in
  `tests/ytparse.test.ts`.
- `rec:next` = continuazione radio col contesto: `stationCtx` in PlayerState
  ('station:<id>' | 'radio:artist:<n>' | 'radio:genre:<tag>', settato da
  playStation/startStation/startRadio) → `radioNext` chiama `rec.next`
  (upNext filtrato sui gusti + ancora al seme). Nei play successivi la regola
  è `stationCtxForPlay` (queueOps.ts): next/playAt/skip passano la STESSA
  reference di `player.queue` e conservano il contesto; solo cambiare lista
  (o un play singolo senza coda) lo azzera — NON azzerarlo a ogni play senza
  flag `radio`, o la radio perde il tema dopo il primo brano. Senza contesto
  fallback `yt.upNext` nudo. Offline: `offlineContinue` (offlineRec.ts) replica
  filtro/ordine con `localTaste` + `localSkipKeys` (localData.ts) — stessa
  chiave `trackBaseKey` per skip/hide/unlike accodati.
- Audit live: `node scripts/audit-stations.mjs` (13 check CDP: lista, no autoplay,
  play esplicito, radio infinita, back, radio genere), `node scripts/audit-spotify.mjs`
  (17 check: liked-list, mix genere, sidebar, enqueue, sleep timer, tile Sfoglia,
  radio default ON) e `node scripts/audit-stations-v2.mjs` (15 check su
  user-data-dir isolato: pertinenza gusti, blocco fuzzy, seed ~30%, rec:next,
  vid_cache — NON tocca l'istanza installata).

## Feature Spotify-like (dove vivono)


- `autoPlaylist` in recommend.ts accetta: `'top'|'nuove'|'liked'`, `artist:<n>`,
  `genre:<tag>` (mix di genere — i "Daily Mix"). La card "Brani che ti piacciono"
  è pinned in Playlists (`LIKED`) e in sidebar (LibrarySection). In `'top'` e
  `'liked'` affinità/dedup sono su `trackBaseKey`: `trackAffinity` è indicizzata
  sul titolo base, quindi la chiave esatta perderebbe remaster/feat./live.
- Sidebar "La tua libreria" (`LibrarySection` in Sidebar.tsx): preferiti pinned +
  playlist → `openAutoList('liked')` / `openPlaylistById(id)` (deep-link: lo store
  porta `autoOpen`/`plSel`, consumati da Playlists.tsx — pattern one-shot: il
  consumer deve resettare a null).
- `enqueue(t)` nello store = "Aggiungi in coda" (dedup su videoId E artist|title).
- Sleep timer: `sleepAt`/`sleepEndOfTrack`/`setSleepTimer` nello store; la pausa
  "a fine brano" è consumata in PlayerBar `onEnded` (se lo aggiungi altrove,
  consuma il flag UNA sola volta). UI: SleepTimer in PlayerBar + MobileSleep in
  NowPlaying (la barra lo nasconde su mobile).
- `player.radio` default ON + persistito in `mh-pref-player` (autoplay Spotify).
  `radioNext` dedup-a e usa `appendRadioFresh` (queueOps.ts): il prossimo è il
  PRIMO fresco alla lunghezza pre-concat — in shuffle `queueIndex+1` sarebbe un
  brano già suonato — poi trima la coda (25 brani dietro l'indice).
- Menu ⋮ universale di TrackRow: coda, radio artista, playlist, CD. Su mobile
  (<768px) la riga mostra SOLO Cuore+⋮ e il menu diventa bottom-sheet con tutte
  le azioni (CD, download PC/telefono, dislike, sposta, rimuovi) — il titolo
  ha priorità di spazio. Desktop invariato: icone on-hover + popover ancorato.
- NowPlaying è un overlay `fixed inset-0 z-[80]` renderizzato in portal: mentre
  è aperto la mini PlayerBar usa `hidden` (niente controlli duplicati) ma resta
  montata per gli `<audio>`; il banner offline resta sotto e va a capo su mobile.
  Il box video ha watchdog 9s/falsy→fallback copertina: mai rettangolo nero offline.
  Il chip "stream a rischio" è solo per sorgenti remote (`!cur.filePath`).
- NowPlaying ha un footer trasporto proprio (seek + minutaggio + Prev/Play/
  Next): su mobile è l'UNICO scrub preciso (la mini-bar non ha slider) e in
  fullscreen gli unici comandi. In cinema-idle sparisce col resto della UI.
- Gate stazioni PC zero-config: i semi 'tag'/'tagtracks' vengono da
  `tagTopArtists`/`tagTopTracks` in sources.ts — cascata Last.fm (se chiave)
  → catalogo Deezer per-genere (`/genre` + `/genre/{id}/artists` +
  `/chart/{id}/tracks`, zero-config). `sceneVeto` distingue junk universale
  (karaoke/kids/tribute) e scene REGIONALI calibrate su `settings.country`
  (in India Bollywood è tema, non leak).
- **Traduzione testi in italiano (dicembre 2026, NON regredire)**: il tab Testo
  di NowPlaying ha il selettore Originale/Italiano (pref dispositivo
  `mh-pref-lyr-lang`; il karaoke cinema segue la stessa scelta). La traduzione
  vive TUTTA nel renderer (`translateLyrics.ts`): endpoint Google Translate
  gratuito `client=gtx` (ACAO *, CSP connect-src già aperta) — UN solo percorso
  per desktop/pairato/autonomo, niente canale IPC/HTTP dedicato, i PC vecchi
  non c'entrano. **MAI mhFetch/CapacitorHttp per questo endpoint** (bug 0.6.8,
  misurato su emulatore+telefono): Google fingerprinta il TLS/HTTP2 — le
  richieste OkHttp native prendono 429 "unusual traffic" SEMPRE, la fetch
  della WebView (Chromium) e dei browser passa; l'endpoint è CORS-aperto e la
  fetch plain funziona ovunque compreso l'APK. Altre regole: righe unite con
  '\n' in un unico POST (Google preserva le newline — verificato sul campo,
  contesto migliore della riga singola), mismatch di conteggio → fallback
  per-riga TUTTO-O-NIENTE (una riga fallita = blocco fallito: mezze traduzioni
  cachate avvelenano per sempre, il contenuto è la chiave e non scade mai);
  guardia anti-avvelenamento: traduzione identica all'originale con lingua
  rilevata ≠ target → null, non cachata; allineamento 1:1 SEMPRE (karaoke/
  click-to-seek intatti); cache content-addressed memoria + localStorage
  `mh-lyrtrans-cache-v2` (cap 80, mai namespacizzata per utente — v1 invalidata
  perché potenzialmente avvelenata sui device colpiti dal 429); traduzione lazy
  alla prima selezione — mai scaricarla per chi non la usa; se la lingua
  rilevata è 'it' la UI mostra la nota "già in italiano"; errore rete →
  messaggio inline con Riprova, mai cachare i fallimenti. Test offline con
  fetch iniettata (`__setTranslateFetchForTests`): tests/translate-lyrics.test.ts;
  audit rete vera: `node scripts/audit-lyr-translate.mjs` — ma attenzione: su
  desktop passa SEMPRE (fetch Chromium), il bug Android lo vede solo un test
  su device/emulatore reale via CDP (scripts/debug-lyr-translate-apk.mjs).
