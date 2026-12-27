// GUSTI — unica fonte di verità per normalizzatori, chiavi brano e pesi dei
// segnali. Importato sia dal main (engine/library/recommend) sia dal renderer
// (localData/offlineRec): la parità PC↔telefono è strutturale, non un test
// manuale. Chi modifica un comportamento lo cambia QUI, una volta sola.

// Forma canonica per confronti su artisti/titoli: lowercase, senza diacritici
// ("Måneskin" = "maneskin"), solo a-z0-9 e spazi ("AC/DC" = "acdc").
// MAI usarla come argomento delle API esterne: "acdc" fallisce i lookup —
// la forma norm serve solo a chiavi e confronti interni.
export const normText = (s: string): string => (s ?? '').toLowerCase()
  .normalize('NFD').replace(/[̀-ͯ]/g, '') // combining diacritics U+0300-U+036F
  .replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();

// Genere/tag: separatori e punteggiatura diventano SPAZI, non spariscono
// ("hip-hop" ID3 = "hip hop" Last.fm, "R&B" = "r b").
export const normTag = (s: string): string => (s ?? '').toLowerCase()
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();

// Chiave CANONICA di un genere: le fonti chiamano la stessa cosa in modi
// diversi (iTunes 'Hip-Hop/Rap' e 'Hip-Hop', Last.fm 'hip hop', MB 'rap') e
// senza canonizzazione il gusto si frammenta su chiavi che non si incontrano
// mai — misurato in produzione: 'hip-hop/rap' (11.79), 'hip-hop' (1.75) e
// 'hip hop' (0.7) come tre righe separate dello stesso genere. Solo sinonimi
// veri: i sottogeneri (trap, deep house, hard rock) restano sé stessi.
const GENRE_ALIAS: Record<string, string> = {
  'hip hop rap': 'hip hop', 'rap hip hop': 'hip hop', hiphop: 'hip hop', rap: 'hip hop',
  'r b soul': 'r b', rnb: 'r b', 'contemporary r b': 'r b', 'rhythm and blues': 'r b',
  electronica: 'electronic', kpop: 'k pop', 'korean pop': 'k pop', lofi: 'lo fi',
  dnb: 'drum and bass', 'drum bass': 'drum and bass', 'drum n bass': 'drum and bass',
  'pop latino': 'latin', 'latin pop': 'latin', 'urbano latino': 'latin', 'latin urban': 'latin',
  'musica tropical': 'latin', 'latin music': 'latin', latino: 'latin',
  // Forme lunghe ricorrenti nei wiki ('trap music' è il tag MusicBrainz
  // canonico della scena) e convergenza dei decenni: le stazioni anni2000/2010
  // non incontravano mai gli artisti taggati '00s'/'10s' (forma Last.fm).
  'trap music': 'trap', 'house music': 'house',
  '00s': '2000s', '10s': '2010s', '1990s': '90s', '1980s': '80s', '1970s': '70s',
};
export const genreKey = (s: string): string => { const k = normTag(s); return GENRE_ALIAS[k] ?? k; };
// Etichetta di presentazione della chiave canonica: le sigle musicali che la
// normalizzazione ha smontato tornano nella forma in cui si scrivono.
const GENRE_LABEL: Record<string, string> = { 'r b': 'r&b', 'k pop': 'k-pop', 'lo fi': 'lo-fi' };
export const genreLabel = (key: string): string => GENRE_LABEL[key] ?? key;

// Nomi che compongono un credito multiplo ("Anyma, Parisi", "Fred De Palma,
// Anitta, Emis Killa"). I cataloghi conoscono i singoli, non la coppia —
// misurato: ~30 crediti multipli nel profilo reale irrisolvibili con peso
// fino a 50. Da usare SOLO come ripiego quando il nome intero è ignoto:
// "Earth, Wind & Fire" è una band e i cataloghi la conoscono intera.
export const collabParts = (artist: string): string[] => {
  const parts = (artist ?? '').split(/\s*[,&]\s*|\s+(?:feat\.?|ft\.?|featuring|vs\.?|x|e)\s+/i)
    .map((p) => p.trim()).filter((p) => normText(p).length > 1);
  return parts.length > 1 ? parts : [];
};

// Risultato di catalogo che corrisponde DAVVERO all'artista cercato: nome
// esatto, o uno dei nomi del credito in ordine. Mai "il primo che arriva":
// il genere di un omonimo resterebbe in cache per sempre (misurato: query
// multi-artista che risolvevano al genere del primo risultato casuale).
export const pickArtistMatch = <T>(list: T[], query: string, nameOf: (x: T) => string | undefined): T | undefined => {
  for (const q of [query, ...collabParts(query)]) {
    const hit = list.find((x) => normText(nameOf(x) ?? '') === normText(q));
    if (hit) return hit;
  }
  return undefined;
};

// Etichette che non descrivono musica: i tag MusicBrainz/Last.fm sono un
// wiki libero e arrivano sporchi — misurato in produzione: 'amici 23' (un
// programma TV), 'cd', 'tracks', 'vita spericolata' (un TITOLO di brano),
// 'seen live', 'band', 'political'. Chi le impara come generi avvelena il
// profilo e i chip "i tuoi generi". Mai proporle, mai impararle.
export const JUNK_TAGS = new Set([
  'seen live', 'favorites', 'favourite', 'favorite', 'love', 'hate', 'my favorite',
  'male vocalists', 'female vocalists', 'all', 'misc', 'other', 'various',
  'cd', 'tracks', 'track', 'band', 'bands', 'music', 'musica', 'songs', 'song',
  'political', 'holiday', 'christmas', 'spirituality', 'amici', 'original songs',
  'albums', 'album', 'single', 'singles', 'live', 'cover', 'remix', 'instrumental',
]);
// Euristica oltre alla lista: tag che citano un anno a 4 cifre ('eurovision
// 2023 artists') o contengono numeri di edizione sono eventi/edizioni, non
// generi. I decenni musicali ('80s', '90s') NON matchano: si scrivono senza
// il secolo. I titoli di brano/album non si possono riconoscere in generale,
// ma sono innocui come RUMORE statistico solo se rari: la difesa vera è il
// filtro per consenso di chi legge.
export const isJunkTag = (tag: string): boolean => {
  const k = normTag(tag);
  if (!k || k.length < 2) return true;
  if (JUNK_TAGS.has(k)) return true;
  if (/\b(19|20)\d{2}\b/.test(k)) return true;
  // Edizioni numerate di non-generi: 'amici 23' è il talent show alla 23ª
  // edizione — il tag meno i numeri di coda è spazzatura nota.
  const stem = k.replace(/(\s+\d+)+\s*$/, '').trim();
  if (stem !== k && (JUNK_TAGS.has(stem) || !stem)) return true;
  return false;
};

// Chiave esatta brano — dedup candidati/coda: stessa canzone anche se il
// videoId cambia (topic channel, re-upload con stesso titolo).
export const trackKey = (artist: string, title: string): string =>
  `${normText(artist)}|${normText(title)}`;

// Titolo "base" per filtri gusto: "(feat. X)", "[Live]", "- Remaster 2011"
// non devono produrre una chiave diversa per lo stesso brano — uno skip su
// "Song" copre anche "Song (Remastered)" e "Song - Live".
export const baseTitleOf = (t: string): string => normText(
  (t ?? '')
    .replace(/\s*[([][^)\]]*[)\]]/g, ' ')
    .replace(/\s+-\s+(?:remaster(?:ed)?|live|remix|acoustic|deluxe|mono|stereo|radio edit|single version|edit|version)\b.*$/i, ' '));

// Chiave fuzzy per i filtri gusto (brani skippati/nascosti, blocchi artista).
export const trackBaseKey = (artist: string, title: string): string =>
  `${normText(artist)}|${baseTitleOf(title)}`;

// Artista primario: il primo della lista ("Prospa, Cloonee, Sybil" → "prospa").
// Chiave LASCA per la dedup delle scalette: la stessa canzone proposta una
// volta col solo artista principale e una volta con tutti i featuring (fonti
// diverse: Last.fm vs Deezer vs query YouTube) non deve occupare due
// posizioni — doppione osservato nella cache reale ("Free Your Mind" di
// Prospa due volte nella stessa stazione techno). Solo la virgola separa:
// '&' resta dentro i nomi (Simon & Garfunkel sono UN artista).
export const primaryArtistOf = (a: string): string => normText((a ?? '').split(',')[0]);
export const trackLooseKey = (artist: string, title: string): string =>
  `${primaryArtistOf(artist)}|${baseTitleOf(title)}`;

// Artista "placeholder": NON un'entità reale ma il ripiego di quando i
// metadati mancano — 'Sconosciuto' (fallback ytparse su upload senza artista),
// 'Importato' (file locali senza tag), 'Unknown Artist' dei tag ID3, i
// contenitori da compilation. Impararli come artisti avvelena il profilo:
// 93 play reali finiti su 'sconosciuto' lo avevano reso il 7° "artista amato"
// (peso 121) con decine di co-occorrenze fantasma — mentre i suggerimenti lo
// escludono già come candidato, quindi il peso accumulato non serve a NULLA.
// Regola: l'EVENTO resta (è storia d'ascolto vera) ma il gusto e le
// co-occorrenze non si insegnano — né sul PC né sul telefono (parità).
// Esportato per la migrazione db.ts (bonifica SQL delle righe esistenti):
// la lista è UNICA — chi la tocca lo fa qui.
export const PLACEHOLDER_ARTISTS = new Set([
  'sconosciuto', 'artista sconosciuto', 'importato',
  'unknown', 'unknown artist', 'imported',
  'various', 'various artists', 'artisti vari',
]);
export const isPlaceholderArtist = (artist: string | null | undefined): boolean =>
  PLACEHOLDER_ARTISTS.has(normText(artist ?? ''));

// Forma leggibile di un tag/genere normalizzato: title-case semplice, ma le
// sigle musicali restano maiuscole ("r&b" → "R&B", non "R&b").
export const displayTag = (s: string): string =>
  (s ?? '').replace(/(^|\s|-)([a-zà-ú])/g, (m) => m.toUpperCase()).replace(/\bR&b\b/g, 'R&B');

// Segnale esplicito → peso sul profilo gusti (taste_profile.weight).
// Usata da recordEvent (PC) e localTaste (telefono). 'hide' = dislike
// deliberato: pesa più di uno skip, meno di un unlike esplicito.
export const SIGNAL_WEIGHT: Record<string, number> = {
  like: 3, download: 2.5, burn: 2, play: 1, skip: -1, hide: -2, unlike: -3,
};
export const signalWeight = (type: string): number => SIGNAL_WEIGHT[type] ?? 0;

// Artista scelto in onboarding (lib:tasteSeed): pesa come 2 like. Stessa
// costante su PC (engine.seedTaste) e telefono (localData.localTaste) —
// un seed fatto a PC spento deve influenzare i gusti locali come quelli
// arrivati via drain.
export const SEED_WEIGHT = 6;

// Completamento ascolto → peso gusto. Stessa regola su PC e telefono:
// ≥85% della durata (o ≥4 min senza durata nota) = ascolto completo (+1.2,
// come un mezzo like); ≥25% E ≥30s = parziale (evento registrato, gusto 0);
// sotto = troppo poco per contare.
// Senza durata nota il parziale era IMPOSSIBILE (ratio=0): un ascolto di 2-3
// minuti di uno stream senza metadati spariva dalle statistiche. Il tetto
// assoluto di 90s approssima il 25% di un brano tipico (3-4 min).
export const LISTEN_COMPLETE_WEIGHT = 1.2;
export const LISTEN_MIN_S = 30;
export const listenClass = (playedS: number, durationS?: number): 'complete' | 'partial' | null => {
  const dur = durationS && durationS > 0 ? durationS : undefined;
  const ratio = dur ? playedS / dur : 0;
  if (ratio >= 0.85 || (!dur && playedS >= 240)) return 'complete';
  if ((ratio >= 0.25 || (!dur && playedS >= 90)) && playedS >= LISTEN_MIN_S) return 'partial';
  return null;
};
export const listenTasteWeight = (playedS: number, durationS?: number): number =>
  listenClass(playedS, durationS) === 'complete' ? LISTEN_COMPLETE_WEIGHT : 0;

// Il segnale sull'artista gocciola su tag Last.fm / genere ID3 al 35%.
export const TAG_SPILL = 0.35;

// ---- Decadimento temporale — UNICA formula, condivisa PC↔telefono ----
// Il peso memorizzato è sempre "a updatedAt": chi scrive decade prima il
// residuo POI somma il delta (bumpTaste sul PC, fold dei segnali sul
// telefono); chi legge porta a "ora". I positivi svaniscono in ~45gg
// (half-life), i negativi in ~90gg (un blocco resta affidabile a lungo ma
// si estingue da solo). Senza il telefono ereditava pesi CONGELATI:
// blocchi eterni e gusti che non invecchiavano mai a PC spento.
export const HALF_LIFE_POS_DAYS = 45;
export const HALF_LIFE_NEG_DAYS = 90;
export const decayedWeight = (w: number, updatedAt: number, now = Date.now()): number => {
  const days = Math.max(0, (now - updatedAt) / 86_400_000);
  return w * Math.pow(0.5, days / (w >= 0 ? HALF_LIFE_POS_DAYS : HALF_LIFE_NEG_DAYS));
};

// Replay ESATTO della semantica bumpTaste del PC su una serie di segnali
// ordinati nel tempo: si parte da (w0 ancora t0) — la riga della cache PC o
// zero — e per ogni segnale si decade il residuo fino al suo ts POI si somma
// il delta. Uscita: peso decaduto a `now`, identico a ciò che leggerebbe il
// PC se gli stessi segnali fossero passati da bumpTaste. I segnali più
// vecchi dell'ancora (accodati prima dello snapshot ma non ancora drenati)
// non ri-decadono all'indietro: decayedWeight clampa a 0 giorni.
export interface TasteSignal { ts: number; delta: number }
export const foldTasteSignals = (w0: number, t0: number, signals: TasteSignal[], now = Date.now()): number => {
  let w = w0, t = t0;
  for (const s of [...signals].sort((a, b) => a.ts - b.ts)) {
    w = decayedWeight(w, t, s.ts) + s.delta;
    t = Math.max(t, s.ts);
  }
  return decayedWeight(w, t, now);
};

// ---- Affinità per brano: tabella pesi + half-life, unica fonte ----
// Sul PC (engine.trackAffinity) la legge la tabella events; sul telefono il
// log dei segnali accodati — stessa mappa, stesso decadimento, stessa chiave.
// Chiave: titolo BASE (trackBaseKey) — un like su "Song (Remastered)" è amore
// per "Song": prima il PC indicizzava sulla chiave esatta e l'affinità si
// spezzava tra versioni dello stesso brano (remaster/live/edit).
export const AFFINITY_WEIGHT: Record<string, number> = {
  play: 0.6, complete: 1.4, partial: 0.2, like: 3, skip: -1.5, hide: -3, unlike: -3, burn: 1.5, download: 1,
};
export const AFFINITY_HALF_LIFE_DAYS = 40;
// Saldo decaduto di una serie di eventi (type, ts) per lo stesso brano.
export const affinityOf = (evs: { type: string; ts: number }[], now = Date.now()): number => {
  let s = 0;
  for (const e of evs) {
    const w = AFFINITY_WEIGHT[e.type];
    if (!w) continue;
    s += w * Math.pow(0.5, Math.max(0, (now - e.ts) / 86_400_000) / AFFINITY_HALF_LIFE_DAYS);
  }
  return s;
};

// ---- Soppressione brani ("negativeTracks"): conteggio DECADUTO, unica regola ----
// Prima versione: conteggi interi su TUTTA la storia — due skip di un anno fa
// tenevano il brano sepolto per sempre anche a gusti cambiati, e la soglia non
// scattava mai comunque (ogni skip era inseparabile dal suo play). Ora ogni
// skip/hide/play pesa 1 alla nascita e decade con half-life 90gg — la stessa
// dei pesi gusto negativi: la memoria del rifiuto è lunga ma non eterna.
// Verdetto: il brano è sepolto se il peso skip supera una soglia minima
// (un solo skip fresco = 1.0 NON basta: è rumore) E supera il peso dei play.
// Conseguenze volute:
//   · 2 skip freschi (2.0) seppelliscono ~37gg; 3 skip ~90gg; 5 skip ~7 mesi —
//     la pena scala con l'evidenza e il perdono arriva da solo col tempo;
//   · riascoltare il brano accumula peso play che controbilancia: il perdono
//     arriva anche per contro-prova, non solo per attesa;
//   · skip e play decadono allo STESSO ritmo: il rapporto è stabile nel tempo,
//     il perdono temporale viene dalla soglia assoluta, non dalla ratio.
export const NEG_HALF_LIFE_DAYS = 90;
export const NEG_SKIP_FLOOR = 1.5;
export const negUnitWeight = (ts: number, now = Date.now()): number =>
  Math.pow(0.5, Math.max(0, (now - ts) / 86_400_000) / NEG_HALF_LIFE_DAYS);
export const negBuried = (sk: number, pl: number): boolean => sk >= NEG_SKIP_FLOOR && sk > pl;

// Macchina a stati (w,t) del conteggio decaduto — gemella di foldTasteSignals
// ma con half-life unica e delta unitario: serve alla compattazione locale
// (localAgg) per piegare una fetta di eventi e riprendere dopo con il
// risultato IDENTICO del fold unico. Eventi fuori ordine non ri-decadono
// all'indietro (clamp a 0 giorni, come foldTasteSignals).
export interface NegCount { w: number; t: number }
export const negCountStep = (c: NegCount, ts: number): void => {
  c.w = c.w * Math.pow(0.5, Math.max(0, (ts - c.t) / 86_400_000) / NEG_HALF_LIFE_DAYS) + 1;
  c.t = Math.max(c.t, ts);
};
export const negCountAt = (c: NegCount, now = Date.now()): number =>
  c.w * Math.pow(0.5, Math.max(0, (now - c.t) / 86_400_000) / NEG_HALF_LIFE_DAYS);

// ---- Annullamento play→skip: la stessa regola su PC e telefono ----
// Il renderer registra SEMPRE il play all'avvio e, se si salta entro 30s,
// anche lo skip. Senza annullamento il saldo dei due pesi (+1/−1) era ZERO:
// lo skip non era un segnale ma il nulla — e "negativeTracks" (skip > play)
// non poteva MAI scattare, perché ogni skip era inseparabile dal suo play.
// Regola: uno skip/hide annulla il play dello stesso brano nella finestra
// [skip−max(300s, playedS+30s), skip]. Il renderer registra lo skip quando
// il brano viene abbandonato prima della metà — su una canzone di 3-5 minuti
// vuol dire fino a ~150s dall'avvio, più margini di latenza/coda: 300s copre
// il caso reale senza falsi accoppiamenti; il playedS esteso copre gli skip
// a metà di brani lunghi (la ricerca prende comunque il play più RECENTE
// della stessa traccia, quindi un play completo più vecchio non è mai il
// candidato). Così il saldo netto è il peso dello skip (−1), come da
// tabella, e il conteggio skip-vs-play riflette la realtà: saltare sempre
// lo stesso brano lo sopprime.
export const SKIP_ANNUL_WINDOW_MS = 300_000;

export interface AnnulableEvent {
  type?: string; ts?: number; videoId?: string; trackId?: number | null;
  artist?: string; title?: string; playedS?: number;
}
// Chiave di accoppiamento play↔skip: videoId se c'è, poi id libreria, poi
// artista|titolo normalizzato (stesso brano anche se il videoId cambia).
const annulKey = (e: AnnulableEvent): string =>
  (e.videoId ? `v:${e.videoId}` : e.trackId != null && e.trackId > 0 ? `t:${e.trackId}` : '')
  || (e.artist != null && e.title != null ? `k:${trackBaseKey(e.artist, e.title)}` : '');

// Filtra una lista di eventi (ordinata per ts) togliendo i play annullati
// dagli skip/hide successivi entro finestra. Stesso brano = stessa chiave
// di accoppiamento. Uno skip annulla UN solo play (il più recente libero).
export const annulPlaysForSkips = <T extends AnnulableEvent>(events: T[]): T[] => {
  const out = events.map((e) => ({ e, dead: false }));
  // play in attesa per chiave: indice in out, dal più vecchio
  const open = new Map<string, number[]>();
  const keys = out.map(({ e }) => {
    const k = annulKey(e);
    // Fallback incrociato: un play per videoId può essere annullato da uno
    // skip per artista|titolo (o viceversa) — si indicizzano entrambe.
    const alt = e.artist != null && e.title != null ? `k:${trackBaseKey(e.artist, e.title)}` : '';
    return [k, alt].filter((x, i, arr) => x && arr.indexOf(x) === i);
  });
  const ordered = out.map((x, i) => ({ x, i })).sort((a, b) => (a.x.e.ts ?? 0) - (b.x.e.ts ?? 0));
  for (const { x, i } of ordered) {
    const e = x.e;
    if (e.type === 'play') {
      for (const k of keys[i]) {
        const l = open.get(k) ?? [];
        l.push(i); open.set(k, l);
      }
      continue;
    }
    if (e.type !== 'skip' && e.type !== 'hide') continue;
    const t = e.ts ?? 0;
    const windowMs = e.playedS && e.playedS > 0
      ? Math.max(SKIP_ANNUL_WINDOW_MS, (e.playedS + 30) * 1000)
      : SKIP_ANNUL_WINDOW_MS;
    // Candidati: le chiavi dello skip, il play libero più recente in finestra
    let best = -1;
    for (const k of keys[i]) {
      const l = open.get(k);
      if (!l?.length) continue;
      const top = l[l.length - 1];
      const pts = out[top].e.ts ?? 0;
      if (pts <= t && t - pts <= windowMs && (best < 0 || pts > (out[best].e.ts ?? 0))) best = top;
    }
    if (best >= 0) {
      out[best].dead = true;
      for (const k of keys[best]) {
        const l = (open.get(k) ?? []).filter((x) => x !== best);
        if (l.length) open.set(k, l); else open.delete(k);
      }
    }
  }
  return out.filter((x) => !x.dead).map((x) => x.e);
};

// Soglia "artista bloccato" nelle scalette: UNO skip (-1) non basta a bandirlo —
// serve un segnale più deciso (hide -2, unlike -3) o più segnali negativi che si
// sommano nel tempo. Col decadimento (~90gg per i negativi) il blocco si estingue
// da solo. Usata da recommend.ts (PC) e offlineRec.ts (telefono): stessa soglia.
export const artistWeightBlocked = (w: number): boolean => w < -1;

// "Il nome `base` è contenuto in `candidate` a PAROLE INTERE": ogni parola di
// `base` dev'essere una parola del candidato — "jovanotti" copre "jovanotti
// feat. x" e "lorenzo jovanotti cherubini", ma "nas" NON copre "anastacia" o
// "jonas brothers", "sanremo" non copre "r.e.m." ("rem") e "max pezzali" non
// copre "max" (direzione unica: il nome contenuto, non il contrario).
export const artistNameContained = (base: string, candidate: string): boolean => {
  const a = normText(candidate), b = normText(base);
  if (!a || !b) return false;
  if (a === b) return true;
  const words = new Set(a.split(' '));
  return b.split(' ').every((w) => words.has(w));
};

// Match del BLOCCO gusti: come artistNameContained ma i nomi bloccanti di <3
// caratteri non bastano (un blocco su 1-2 lettere è prova troppo debole).
export const artistBlockedMatch = (blocked: string, candidate: string): boolean =>
  normText(blocked).length >= 3 && artistNameContained(blocked, candidate);

// ---- Pulizia titoli da upload YouTube ----
// "(Official Video)", "[Lyrics]", " - 4K", " | Official Audio" e il prefisso
// "Artista - " quando l'artista è già noto: packaging da upload, non titolo.
// Pulire QUI (fonte unica PC↔telefono) = titolo pulito in display, nomi file,
// tag MP3 e CD-Text senza toccare nessun consumatore. Le chiavi NON la usano:
// trackKey/baseTitleOf normalizzano da soli — la pulizia è solo estetica.
const TITLE_NOISE_WORDS = new Set([
  'official', 'ufficiale', 'music', 'lyrics', 'lyric', 'lyrical', 'video', 'audio',
  'visualizer', 'visualiser', 'videoclip', 'clip', 'hd', 'hq', 'uhd', '4k', '8k', 'mv', 'm', 'v', 'vevo',
  'color', 'colour', 'coded', 'eng', 'sub', 'subs', 'subbed', 'subtitle', 'subtitles',
  'espanol', 'español', 'esp', 'ita', 'italiano', 'testo', 'traduzione', 'fanmade', 'fan', 'made',
  'original', 'motion', 'picture', 'soundtrack', 'ost', 'from', 'the', 'of', 'version',
  'edit', 'explicit', 'clean', 'dirty', 'censored', 'full', 'song', 'track', 'single',
  'ep', 'prod', 'prod.', 'with', 'lyricvideo', 'audiovideo',
]);
// Un gruppo (...) / [...] si elimina SOLO se OGNI parola interna è rumore:
// "(Official Video)" sparisce, "(feat. X)"/"(Remastered 2011)"/"(Live)" restano.
const noiseOnly = (s: string): boolean => {
  const toks = s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  return toks.length > 0 && toks.every((t) => TITLE_NOISE_WORDS.has(t));
};
export const cleanTitle = (title: string, artist?: string): string => {
  let t = (title ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return t;
  // "Artista - Titolo" con artista già noto → solo il titolo ("Sally" non "Vasco Rossi - Sally")
  if (artist) {
    const m = /^(.{1,60}?)\s*[-–—]\s+(.+)$/.exec(t);
    if (m && normText(m[1]) === normText(artist)) t = m[2].trim();
  }
  // Parentesi/quadre interamente rumore-video → via; quelle informative restano intatte
  t = t.replace(/[([]\s*([^()[\]]*)\s*[)\]]/g, (m, inner) => (noiseOnly(String(inner)) ? ' ' : m));
  // Coda "- Official Video" / "| Lyrics" / "- 4K" (anche ripetuta) — un token
  // non-rumore nel gruppo coda salva tutto ("Song - Live" non si tocca).
  let prev: string;
  do {
    prev = t;
    // ATTENZIONE: qui la coda deve restare un'UNICA classe di caratteri —
    // `(?:[\w.]+[\s,/]*)+` era backtracking catastrofico: un titolo YT con
    // una lunga sequenza di token (emoji/unicode in coda) congelava il main
    // per minuti (ricerche e stazioni appese senza errori).
    t = t.replace(/\s*[-–—|]\s*([\w.,\s/]+)$/, (m, tail) =>
      noiseOnly(String(tail)) ? '' : m);
    t = t.replace(/\s{2,}/g, ' ').trim();
  } while (t !== prev && t.length > 0);
  return t || (title ?? '').trim(); // mai restituire vuoto: ripiego sul titolo originale
};

// ---- Filtro "canali-compilation" condiviso PC↔telefono ----
// Su YouTube molti risultati per query tematiche sono upload di canali playlist
// ("THE GYM BEATS", "Jazz and Blues Experience"): megamix spacciati per brani.
// Il filtro è però a STRATI, non una blacklist di parole: `jazz`, `chill`,
// `acoustic`, `gym`, `tv`, `channel`… sono anche nomi di artisti veri (TV Girl,
// Modern Jazz Quartet, Acoustic Alchemy, Gym Class Heroes). Regole:
//   · peso positivo nel profilo (artista o brano) => mai junk: se l'utente lo
//     ama non è spam, qualunque cosa dica la regex;
//   · artista verificato da catalogo (Deezer/iTunes/MusicBrainz/Last.fm) =>
//     parole-tema e suffissi ambigui non sono prova di canale; restano fuori
//     solo i marcatori di contenuto non-musicale (karaoke/lyrics/canale fake);
//   · suffissi (`Music`, `Mix`, `Nation`…) solo come parola separata finale —
//     Imagination/OSOCITYNATION/alexrainbirdMusic non collimano — con whitelist
//     di artisti veri noti (Roxy Music, Little Mix, Chillhop Music…);
//   · una parola-tema sola non basta: servono due segnali deboli nel nome
//     ("Slow Acoustic", "Jazz and Blues Experience") oppure un contesto di
//     compilation (titolo generico + upload lungo). La durata oltre 13 minuti
//     NON è più una prova autonoma: esistono brani lunghi veri, specialmente
//     jazz/classica/prog.
export interface JunkFilterOpts {
  artistWeight?: number;   // peso dell'artista nel profilo utente (>0 salva)
  trackWeight?: number;    // affinità del brano nel profilo utente (>0 salva)
  verifiedArtist?: boolean;// l'artista arriva da catalogo/classificazione esterna
  channelEvidence?: boolean;// altro segnale già noto di upload da canale/mix
  artist?: string;         // usato da junkTitle per "Best of <artista>"
}

const junkPositive = (opts?: JunkFilterOpts): boolean =>
  (opts?.artistWeight ?? 0) > 0 || (opts?.trackWeight ?? 0) > 0;

// Eccezioni note: il suffisso è parte del nome d'arte, non un marchio di canale.
const JUNK_ARTIST_ALLOW = new Set([
  'little mix', 'roxy music', 'chillhop music', 'orchestra italiana', 'alien nation',
]);

// Tokenizzazione permissiva solo per il filtro: underscore/trattini contano come
// separatori ("THE_GYM_BEATS", "Hit-Boy"), a differenza della chiave normText.
const junkTokens = (s: string): string[] => (s ?? '').toLowerCase()
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .split(/[^a-z0-9]+/).filter(Boolean);

// Marcatori che non descrivono un artista nemmeno se il catalogo li conosce:
// karaoke/lyrics sono tipi di upload, le byline generate e gli emoji decorativi
// non sono un nome d'arte, il decennio nel nome è un canale-tema.
const JUNK_ARTIST_CONTENT = /\b(karaoke|lyrics)\b/i;
const JUNK_ARTIST_STRUCT = /\bmusic\s+for\b|\bbrain\s+power\b|\b\w+['’]s\s+tunes\b|\bai[-\s]?music\b/i;
const JUNK_ARTIST_DECADE = /(^|\s)\d{2,4}s\b/i;
const JUNK_ARTIST_FANCY = /[\u{1D400}-\u{1D7FF}\u{1F000}-\u{1FAFF}]/u;
const JUNK_ARTIST_GENERIC = /\b(male|female) (singer|vocalist)|\bduet with\b|\bgroup of (singers|musicians)\b|\bwith guitar\b|\bsinger with\b/i;

// Parole esplicite da canale, ma non così specifiche da ignorare una verifica
// esterna (esistono progetti/cataloghi con nomi ambigui).
const JUNK_ARTIST_CHANNEL_WORD = /\b(playlist|megamix|nonstop|non-stop|jukebox)\b/i;

// Suffissi tipici SOLO se parola separata finale: "Roxy Music" e "Little Mix"
// restano nel mirino della regex ma sono salvati dalla whitelist; "Imagination",
// "OSOCITYNATION" e "alexrainbirdMusic" non sono affatto un match.
const JUNK_ARTIST_TAIL = /\s(music|musik|musica|beats|beatz|covers|nation|holics|records|fm|tv|mix|productions?|italiana|italiano)\s*$/i;

// Parole deboli: una sola non prova niente (sono generi, mood o nomi propri),
// due insieme descrivono tipicamente un canale curato. I suffissi sopra restano
// un segnale a parte perché storicamente sono il marchio dei canali playlist.
const JUNK_ARTIST_SOFT = new Set([
  'vibe', 'vibes', 'chill', 'relax', 'relaxing', 'motivation', 'workout', 'fitness',
  'gym', 'training', 'universe', 'melody', 'melodies', 'media', 'vinyl', 'session',
  'sessions', 'cafe', 'tv', 'official', 'channel', 'instrumental', 'acoustic',
  'ambient', 'grooves', 'classic', 'classics', 'classical', 'hit', 'hits',
  'essentials', 'jazz', 'blues', 'tunes', 'reggaeton', 'lounge', 'lofi',
  'chillhop', 'synthwave', 'retrowave', 'phonk', 'sleep', 'study', 'slow',
  'beat', 'beats', 'soul', 'roots', 'latin', 'latino', 'aloha', 'flashback',
  'best', 'uploader',
]);
// Parole molto più tipiche di un canale upload che di un progetto musicale:
// da sole valgono due segnali deboli, ma una verifica esterna le salva.
const JUNK_ARTIST_STRONG = new Set(['production', 'productions']);

const junkArtistSoftSignals = (artist: string): number => {
  const toks = new Set(junkTokens(artist));
  let n = 0;
  for (const t of toks) {
    if (JUNK_ARTIST_SOFT.has(t)) n += 1;
    else if (JUNK_ARTIST_STRONG.has(t)) n += 2;
  }
  if (/\blo-?fi\b/i.test(artist) && !toks.has('lofi')) n += 1;
  if (/\broad\s+trip\b/i.test(artist)) n += 1;
  return n;
};

export const junkArtist = (artist: string, opts?: JunkFilterOpts): boolean => {
  if (!artist) return false;
  if (junkPositive(opts)) return false;
  const na = normText(artist);
  if (JUNK_ARTIST_ALLOW.has(na)) return false;
  if (JUNK_ARTIST_CONTENT.test(artist) || JUNK_ARTIST_STRUCT.test(artist)
    || JUNK_ARTIST_DECADE.test(artist) || JUNK_ARTIST_FANCY.test(artist)
    || JUNK_ARTIST_GENERIC.test(artist)) return true;
  if (opts?.verifiedArtist) return false;
  if (JUNK_ARTIST_CHANNEL_WORD.test(artist) || JUNK_ARTIST_TAIL.test(artist)) return true;
  const soft = junkArtistSoftSignals(artist);
  return soft >= 2 || (soft >= 1 && !!opts?.channelEvidence);
};

// ---- Titoli ----
// Marcatori forti: formato compilation/upload, non un titolo di canzone. Sono
// volutamente più stretti della vecchia regex unica: "Best of You", "Hits
// Different", "Training Season" e "2 Minutes to Midnight" NON sono compilation.
const JUNK_TITLE_HARD_RES = [
  /\bmegamix\b/i,
  /\bplaylist\b/i,
  /\btop\s+\d+\b/i,
  /\bvol\.?\s*\d+\b/i,
  /\bcompilation\b/i,
  /\bmedley\b/i,
  /\bmashup\b/i,
  /\bfull\s+album\b/i,
  /\balbum\s+compl[eè]t[oaie]?\b/i,  // "Album Complet/Complète/Completo/Completa" — upload integrali FR/IT (niente "full mix": è una versione legittima dei singoli dance)
  /\bcollection\b/i,
  /\bmost\s+famous\b/i,
  /\bmasterpieces?\b/i,
  /\bmost\s+viral\b/i,
  /\|/,
  /\bspotify\b/i,
  /\bkaraoke\b/i,
  /\bdj\s+set\b/i,
  /\bcontinuous\s+mix\b/i,
  /\bminimix\b/i,
  /\bin\s+the\s+mix\b/i,
  /\bmixed\s+by\b/i,
  /\bsetlist\b/i,
  /\bpodcast\b/i,
  /\bepisode\b/i,
  /\bep\.?\s*\d+\b/i,
  /\blive\s+set\b/i,
  /\ble\s+più\s+belle\b/i,
  /per\s+l['’]anima/i,
  /\bmusica\s+per\b/i,
  /\bcanzoni\s+italiane\b/i,
  /\bmotivational\b/i,
  /\basmr\b/i,
  /\boldies\b/i,
];

// "Best of" è compilation solo se il complemento è un anno/decennio/genere o
// l'artista stesso. "Best of You" (Foo Fighters) resta una canzone.
const bestOfCompilation = (title: string, artist?: string): boolean => {
  const m = /\bbest\s+of\s+(.+)$/i.exec(title);
  if (!m) return false;
  const rest = normText(m[1]);
  if (!rest) return false;
  if (/^(?:the\s+)?(?:\d{4}s?|\d{2}s)\b/.test(rest)) return true; // 1984/90s/the 80s
  if (/^(?:all\s+time|rock|pop|jazz|blues|soul|funk|disco|dance|house|techno|metal|punk|country|folk|reggae|reggaeton|latin|italian|classical|bossa|lofi|chill|synthwave|retrowave|phonk)\b/.test(rest)) return true;
  const a = normText(artist ?? '');
  return !!a && (rest === a || rest.startsWith(`${a} `));
};

// "Hits" è compilation solo da titolo/quantità/genere: "Greatest Hits",
// "Motown Hits of All Time", "Pop Hits 2026". "Hits Different" no.
const hitsCompilation = (title: string): boolean =>
  /\bgreatest\s+hits\b/i.test(title)
  || /\bhits\s+(?:of\b|vol\.?\s*\d+\b|\d{4}\b|\d{2}s\b)/i.test(title)
  || /\bhits\s*$/i.test(title.trim())
  || /\b(?:pop|rock|country|dance|party|latin|italian|summer|workout|gym|love|motown|soul|reggaeton|70s|80s|90s)\s+hits\b/i.test(title);

// Durata scritta come durata ("3 Hours of...", "90 Minuti di..."), non un
// numero qualunque vicino a minutes/hours: "2 Minutes to Midnight" è salvo.
const durationCompilation = (title: string): boolean =>
  /\b\d+\s*(?:hours?|hrs?|h)\s+of\b/i.test(title)
  || /\b\d+\s*(?:minutes?|mins?)\s+of\b/i.test(title)
  || /\b\d+\s*(?:ore|minuti)\s+(?:di|della)\b/i.test(title);

// Formule generiche da upload tematico. Qui sì che il nome del tema è rumore:
// non "chill"/"jazz" ovunque, ma "<tema> music/songs/beats/mix" e simili.
const JUNK_TITLE_THEME_OBJECT = /\b(?:chill|lo-?fi|jazz|classical|acoustic|ambient|instrumental|blues|soul|country|reggaeton|phonk|retrowave|synthwave|bossa\s+nova|workout|gym|fitness|training|relaxing|lounge|sleep|study)\b[^\n]{0,45}\b(?:music|songs|beats|playlist|mixtape|mix|classics)\b/i;
const JUNK_TITLE_OBJECT_THEME = /\b(?:music|songs|beats)\s+(?:for|to|per)\s+(?:study|sleep|workout|gym|training|relax|relaxing|chill)\b/i;
const JUNK_TITLE_ACOUSTIC = /\b(?:relax|relaxing|peaceful|serenity|morning)\b[^\n]{0,45}\bacoustic\s+guitar\b|\bacoustic\s+guitar\s+(?:music|songs|mix|playlist)\b/i;
const JUNK_TITLE_LOVE_SONGS = /\b(?:best|greatest|romantic|beautiful|top)\s+love\s+songs\b|\blove\s+songs\s+(?:collection|playlist|mix|vol\.?\s*\d+\b|\d{4}\b)/i;
const JUNK_TITLE_TRIBUTE = /\btribute\s+to\b|\b(?:band|artist)\s+tribute\b/i;
const JUNK_TITLE_MIXFORM = /^mix\s+|\b(?:reggaeton|retrowave|synthwave|phonk|techno|house|dance|party|workout|gym|latin|pop|rock|country|lo-?fi|chill|jazz)\s+mix\b|\b(?:songs|music|tracks)\s+mix\b/i;
const JUNK_TITLE_NONSTOP = /\bnon-?stop\b[^\n]{0,35}\b(?:mix|music|songs|hits)\b|\b(?:mix|music|songs|hits)\b[^\n]{0,35}\bnon-?stop\b/i;
// Versioni da re-upload quando sono packaging ("- slowed & reverb", "(sped up)"),
// non quando la parola è il titolo ("Reverb").
const JUNK_TITLE_VERSION = /[([][^)\]]*\b(?:slowed|sped(?:\s+up)?|nightcore|reverb|bass\s+boosted|8d)\b[^)\]]*[)\]]|[-–—|]\s*(?:slowed|sped(?:\s+up)?|nightcore|reverb|bass\s+boosted|8d)\b[^\n]*$/i;
// Suffissi "(…)" da compilation/mixtape: "(Extended/Club/Radio/VIP/Dub/Original
// Mix)" restano release legittime, questi no.
const JUNK_TITLE_PAREN = /[([][^)\]]*\b(?:rave|continuous|dj\s*(?:set|mix)|in\s+the\s+mix|live\s+(?:mix|set)|hour\s+mix|minimix|festival\s+(?:mix|anthem)|bootleg)\b[^)\]]*[)\]]/i;
const JUNK_TITLE_FANCY = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

const junkTitleSoft = (title: string): boolean =>
  JUNK_TITLE_THEME_OBJECT.test(title) || JUNK_TITLE_OBJECT_THEME.test(title)
  || JUNK_TITLE_ACOUSTIC.test(title) || JUNK_TITLE_LOVE_SONGS.test(title)
  || JUNK_TITLE_TRIBUTE.test(title) || JUNK_TITLE_MIXFORM.test(title)
  || JUNK_TITLE_NONSTOP.test(title) || JUNK_TITLE_VERSION.test(title)
  || JUNK_TITLE_PAREN.test(title);

export const junkTitle = (title: string, opts?: JunkFilterOpts): boolean => {
  if (!title || junkPositive(opts)) return false;
  if (JUNK_TITLE_HARD_RES.some((re) => re.test(title))
    || bestOfCompilation(title, opts?.artist)
    || hitsCompilation(title)
    || durationCompilation(title)
    || JUNK_TITLE_FANCY.test(title)) return true;
  // La verifica esterna salva le formule deboli ("Jazz Music" può essere un
  // brano vero in catalogo), non i marcatori forti di compilation/upload.
  if (opts?.verifiedArtist) return false;
  return junkTitleSoft(title);
};

// Segnale debole di titolo generico: da solo non basta, ma insieme a durata
// lunga + parola-tema nel nome artista chiude il cerchio del canale upload.
const titleCompilationCue = (title: string): boolean => {
  // I remix ufficiali "(Extended/Club/Radio/VIP/Dub/Original Mix)" non sono
  // evidenza di compilation.
  const t = title.replace(/[([][^)\]]*\b(?:extended|club|radio|vip|dub|original)\s+mix\b[^)\]]*[)\]]/gi, ' ');
  return durationCompilation(t)
    || /\b(?:music|songs|beats|mixtape|mix|playlist|compilation|classics|hits|megamix|medley|mashup|non-?stop)\b/i.test(t)
    || /\bvol\.?\s*\d+\b/i.test(t);
};

// Oltre ~13 min aumenta il sospetto SOLO se il titolo è già generico: non è
// più un veto autonomo (jazz/classica/prog hanno brani lunghi veri).
const JUNK_LONG_S = 800;
// Oltre 30 min non è praticamente mai una canzone singola ma un DJ set/mix/
// sessione — nessuna raccomandazione (stazioni, radio, suggerimenti) dovrebbe
// contenerlo: è il formato che rende le scalette "incoerenti" e ammazza la
// rotazione. Sotto i 30 passa tutto ("Shine On You Crazy Diamond" è 26 min
// e resta musica vera); sopra non esiste controparte reale se non rarissimi
// epic prog ("Thick as a Brick", 43 min), che sopravvivono comunque se la
// fonte è verificata o il brano piace — un video lunghissimo da query
// YouTube invece no.
const JUNK_SET_S = 1800;
export const junkTrack = (artist: string, title: string, durationS?: number, opts?: JunkFilterOpts): boolean => {
  const o = { ...opts, artist };
  if (junkPositive(o)) return false;
  if (junkTitle(title, o)) return true;
  const longCompilation = durationS != null && durationS > JUNK_LONG_S && titleCompilationCue(title);
  // Durata da compilation + cue di compilation nel titolo: la prova è sul
  // BRANO — non serve che anche il nome artista sembri un canale. Prima il
  // segnale finiva solo in junkArtist e upload con nomi plausibili ("KlangExtase",
  // il nome del DJ) passavano con titoli da megamix ("…Techno/Trance Classics
  // Vinyl Mix", 1h) dentro le stazioni — osservato nella cache reale.
  if (!o.verifiedArtist && longCompilation) return true;
  // "LIVE @ Venue, City" nudo (non tra parentesi): upload da concerto/DJ set.
  // Sotto i 30min scappa al veto JUNK_SET_S — osservato nella cache reale:
  // "Tita Lau LIVE @ Get Closer, 338 London, UK Tech House / House / Techno"
  // servito come brano della stazione techno. La durata lunga è la prova:
  // un live-track singolo vero sta quasi sempre sotto gli 8 minuti.
  if (!o.verifiedArtist && durationS != null && durationS > JUNK_LONG_S && /\blive\s*@\s*\S/i.test(title)) return true;
  if (!o.verifiedArtist && durationS != null && durationS > JUNK_SET_S) return true;
  const evidence = !!o.channelEvidence || longCompilation;
  return junkArtist(artist, { ...o, channelEvidence: evidence });
};

// Titoli stagionali (Natale): a dicembre YouTube/Last.fm inondano le query di
// genere di musica natalizia — la stazione Rock si riempiva di "Happy Xmas"
// e "Santa Claus" (osservato in audit reale: metà della scaletta). Chi vuole
// musica natalizia la cerca o la ama nei gusti — le stazioni A TEMA devono
// restare sul tema tutto l'anno. Regex volutamente conservativa: niente
// 'santa' da solo ("Santa Monica" degli Everclear è rock, non Natale).
// Le canzoni di Natale senza "christmas/natale" nel titolo scappavano al
// malus stagionale ("Hey Skinny Santa!" in cima alla stazione Rock, osservato
// in audit). 'santa' porta eccezioni di toponimi: Santa Monica/Fe/Maria… non
// sono canzoni natalizie (Everclear, Springsteen).
const SEASONAL_TITLE_RE = /christmas|xmas|x-mas|\bnatale\b|\bnoel\b|navidad|weihnacht|jingle bell|holy night|\bbabbo natale\b|\bsanta\b(?!\s+(monica|fe|maria|barbara|ana|rosa|clara|cruz|lucia|teresa)\b)|sleigh ride|sleigh bell|\brudolph\b|\bfrosty\b|\bmistletoe\b/i;
export const isSeasonalTitle = (title: string | null | undefined): boolean =>
  !!title && SEASONAL_TITLE_RE.test(title);

// ---- Coerenza di tema e di sequenza (scalette/mix) — condivisa PC↔telefono ----

// Etichette ombrello: classificazioni larghe condivise da tanti generi
// ('electronic' su Tinashe non la rende techno, 'pop' su Måneskin non è la
// prova che è pop italiano). Fonte unica: i gate di genere del PC le usano
// per la "prova specifica", tagOverlap le sconta nella coerenza di sequenza.
export const UMBRELLA_TAGS = new Set([
  'pop', 'dance', 'electronic', 'electronica', 'edm', 'hip hop', 'rap', 'rock',
  'alternative', 'indie', 'soul', 'rnb', 'r b', 'jazz', 'folk', 'country',
  'reggae', 'metal', 'punk', 'classical', 'latin', 'world', 'worldwide',
  'soundtrack', 'blues', 'funk', 'italian', 'dance pop', 'urban', 'new wave',
]);

// Un tag ne "copre" un altro se sono uguali o uno contiene l'altro in
// sottostringa (len>2: 'pop' ↔ 'italian pop' — i tag Last.fm/iTunes/
// MusicBrainz non sono uniformi). Bidirezionale: il match STRICT dei primari
// iTunes è una direzione sola e resta nei consumer (wantHitsStrict del PC).
export const tagsCollide = (x: string, y: string): boolean => {
  const a = normTag(x), b = normTag(y);
  if (!a || !b) return false;
  if (a === b) return true;
  // Le forme diverse dello stesso genere si incontrano per chiave canonica:
  // 'rnb' × 'R&B' e 'trap music' × 'trap' sono la stessa cosa ma non hanno
  // rapporto di sottostringa — senza questo passo non collimavano MAI nella
  // coerenza di sequenza e nella prova di tema. Additivo per costruzione:
  // la chiave canonica condivide la normalizzazione, aggiunge solo gli alias.
  if (genreKey(x) === genreKey(y)) return true;
  return a.length > 2 && b.length > 2 && (a.includes(b) || b.includes(a));
};

// Sovrapposizione di genere/tema tra due nuvole di tag: conta le coppie che
// collimano, scontando quelle di soli tag ombrello ('pop'×'pop' è prova
// debole — mezza scala; 'indie pop'×'pop' vale piena perché un lato è
// specifico). Simmetrica per costruzione. 0 quando una nuvola è vuota o
// sconosciuta: l'assenza di informazione non è né prova né controprova.
export const tagOverlap = (a: string[], b: string[]): number => {
  if (!a.length || !b.length) return 0;
  let s = 0;
  for (const x of a) {
    for (const y of b) {
      if (!tagsCollide(x, y)) continue;
      s += UMBRELLA_TAGS.has(normTag(x)) && UMBRELLA_TAGS.has(normTag(y)) ? 0.4 : 1;
    }
  }
  return s;
};

// Sequenza coerente della scaletta: riordina ENTRO finestre corte (win)
// affinché brani vicini condividano genere/tag quando possibile — niente
// frustate jazz→metal→pop nelle scalette multi-genere (per-te, mix, novità).
// Invarianti garantite:
//   · il primo brano non si sposta (è il migliore del ranking: apre la scaletta);
//   · il multiset è identico all'ingresso — nessun brano perso o duplicato;
//   · a parità di sovrapposizione vale l'ordine di ingresso: senza tag noti
//     la sequenza resta quella data (degradazione neutra, mai caos);
//   · mai due brani dello stesso artista adiacenti se nella finestra esiste
//     un'alternativa (l'artista singolo resta ultima spiaggia);
//   · deterministica a parità di ingresso: la varietà tra due aperture viene
//     dal pool/windowShuffle a monte, non da qui.
export const flowOrder = <T>(
  items: T[],
  tagsOf: (x: T) => string[],
  artistOf?: (x: T) => string,
  win = 4,
): T[] => {
  if (items.length < 3) return [...items];
  const rest = items.slice(1);
  const out: T[] = [items[0]];
  while (rest.length) {
    const prev = out[out.length - 1];
    const pt = tagsOf(prev);
    const pa = artistOf ? normText(artistOf(prev)) : '';
    const w = rest.slice(0, win);
    const cands = w.map((x, i) => ({
      i,
      ov: pt.length ? tagOverlap(tagsOf(x), pt) : 0,
      same: !!pa && !!artistOf && normText(artistOf(x)) === pa,
    }));
    const nonSame = cands.filter((c) => !c.same);
    const pool = nonSame.length ? nonSame : cands;
    let best = pool[0];
    for (const c of pool) if (c.ov > best.ov) best = c; // tie → indice minore: ordine d'ingresso
    out.push(w[best.i]);
    rest.splice(best.i, 1);
  }
  return out;
};

// Ancora anti-deriva della continuazione radio (rec:next): quanto il tema del
// contesto premia/penalizza un candidato.
//   · almeno un tag collimante col tema → +0.9 (resta sul tema);
//   · contesto NON strict (mood, stazioni personali) → −0.35 storico: il
//     gusto personale può battere il tema, la larghezza è voluta;
//   · strict (radio/stazioni di genere): artista CLASSIFICATO fuori tema
//     affonda (−0.9 — deriva provata), non classificato paga solo un malus
//     lieve (−0.15 — incertezza, non prova: meglio di un veto cieco ma peggio
//     di un candidato in tema).
export const themeAnchorDelta = (hits: number, classified: boolean, strict: boolean): number => {
  if (hits > 0) return 0.9;
  if (!strict) return -0.35;
  return classified ? -0.9 : -0.15;
};
