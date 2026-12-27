import { normText, isJunkTag, collabParts, pickArtistMatch } from '../../shared/taste';
import { myUserId } from './remote';

// Spillover dei generi a PC spento — parità col TAG_SPILL del PC.
// Sul PC ogni segnale su un artista gocciola al 35% sui tag Last.fm (o sul
// genere ID3 del file). Il telefono non ha Last.fm, ma ha: il genere ID3
// delle tracce in cache (stesso fallback del PC!), iTunes e MusicBrainz —
// le stesse fonti del gate di genere. Questo modulo mantiene la mappa
// artista(norm) → genere, alimentata in due modi:
//   · sincrono e gratis: il campo genre delle righe di libreria cachate
//   · asincrono: lookup iTunes → MusicBrainz, "addestrato" quando un segnale
//     viene accodato (il lookup finisce molto prima della prossima scaletta)
// La mappa condivide la cache `mh-itunes-genres` col gate di offlineRec:
// stessa conoscenza, una sola copia, lookup non duplicati.

const KEY = () => `mh-itunes-genres:u${myUserId()}`;
const VER_KEY = () => `mh-itunes-genres-ver:u${myUserId()}`;
// v2: i lookup precedenti il match esatto assegnavano generi di omonimi e i
// crediti multipli fallivano interamente — stessa migrazione della cache del
// PC (user_version 4). Cache per costruzione: si azzera una volta e torna
// corretta da sola, alimentata dai lookup riparati e dalla fusione col PC.
const CACHE_VER = 2;
let mem: Map<string, string | null> | null = null;

function load(): Map<string, string | null> {
  if (mem) return mem;
  try {
    const ver = parseInt(localStorage.getItem(VER_KEY()) ?? '1', 10);
    if (ver < CACHE_VER) {
      localStorage.removeItem(KEY());
      localStorage.setItem(VER_KEY(), String(CACHE_VER));
      mem = new Map();
      return mem;
    }
  } catch { /* storage assente: memoria e basta */ }
  try { mem = new Map(Object.entries(JSON.parse(localStorage.getItem(KEY()) ?? '{}') as Record<string, string | null>)); }
  catch { mem = new Map(); }
  return mem;
}
function save(): void {
  try {
    if (!mem?.size) return;
    // Merge-on-write: offlineRec.itunesGenreOf tiene la SUA copia in memoria
    // sulla stessa chiave — una scrittura secca da questo lato cancellerebbe
    // i generi scoperti dal gate (e viceversa). Si rilegge il disco e si
    // sovrappone la memoria: l'unione non perde mai le altrui scoperte.
    let disk: Record<string, string | null> = {};
    try { disk = JSON.parse(localStorage.getItem(KEY()) ?? '{}') as Record<string, string | null>; } catch { /* */ }
    const merged = { ...disk, ...Object.fromEntries([...mem].filter((e): e is [string, string] => e[1] != null)) };
    const ok = Object.entries(merged).filter((e): e is [string, string] => e[1] != null).slice(-600);
    if (ok.length) localStorage.setItem(KEY(), JSON.stringify(Object.fromEntries(ok)));
    try { localStorage.setItem(VER_KEY(), String(CACHE_VER)); } catch { /* quota */ }
  } catch { /* quota */ }
}

// Genere noto di un artista (norm) — sincrono: solo ciò che è già in cache.
export function spillGenreOf(artistNorm: string): string | null {
  const c = load();
  const own = c.get(artistNorm) ?? c.get(`mb:${artistNorm}`);
  if (own) return own;
  return null;
}

// Nuvola completa di un artista (norm): il primario iTunes COMPLETA i tag
// MusicBrainz invece di sostituirli — parità col PC (genreKnowledge). Senza
// l'unione la nazionalità ('italian', sta solo in MB) spariva per ogni
// artista che avesse anche il genere iTunes: la stazione italiana e la
// dimensione scena restavano più deboli sul telefono che sul PC.
export function spillTagsOf(artistNorm: string): string[] {
  const c = load();
  const own = c.get(artistNorm);
  const mb = c.get(`mb:${artistNorm}`);
  const all = [...(own ? own.split('|') : []), ...(mb ? mb.split('|') : [])];
  return [...new Set(all.filter(Boolean))];
}

// Accesso grezzo alla mappa condivisa — usato dal gate di offlineRec
// (itunesGenreOf/mbGenreOf) e dai breaker. UNICA copia in memoria per tutto
// il renderer: chi scopre un genere lo rende subito visibile a ogni lettore
// della stessa sessione, e merge-on-write preserva le scritture su disco.
export function gcGet(k: string): string | null | undefined {
  const c = load();
  return c.has(k) ? c.get(k) : undefined;
}
export function gcHas(k: string): boolean { return load().has(k); }
export function gcSet(k: string, v: string | null): void { load().set(k, v); save(); }

// Fusione in massa della conoscenza del PC (canale lib:genreknow): una sola
// scrittura su disco invece di centinaia. Le scoperte locali non si perdono:
// la regola è che una chiave locale già piena vince — il PC aggiunge ciò che
// il telefono non sa, mai sovrascrivere una scoperta fresca con una vecchia.
export function gcMergePc(rows: [string, string, string][]): void {
  const c = load();
  let dirty = false;
  for (const [artist, itunes, mb] of rows) {
    if (!artist) continue;
    // Il PC vince sui conflitti: la sua cache è passata per la migrazione
    // del match esatto, quella locale può essere residuato pre-migrazione
    // su un telefono mai riavviato. Le chiavi che il PC non conosce restano.
    if (itunes && c.get(artist) !== itunes) { c.set(artist, itunes); dirty = true; }
    if (mb && c.get(`mb:${artist}`) !== mb) { c.set(`mb:${artist}`, mb); dirty = true; }
  }
  if (dirty) save();
}

// Arricchisce la mappa dai generi ID3 delle righe di libreria note (cache PC
// + indice telefono): gratis e offline-puro, come il fallback ID3 del PC.
export function harvestLibGenres(rows: { artist?: string; genre?: string }[]): void {
  const c = load();
  let dirty = false;
  for (const t of rows) {
    const a = normText(t.artist ?? '');
    const g = (t.genre ?? '').trim().toLowerCase();
    if (a && g && !c.has(a)) { c.set(a, g); dirty = true; }
  }
  if (dirty) save();
}

// Lookup di rete con pacing gentile: i segnali si accodano a ritmo umano,
// una cadenza minima tra fetch basta a non farsi bloccare. iTunes prima
// (genere primario, una parola pulita), MusicBrainz come riserva (tag uniti
// '|' — la stessa forma che il gate già sa leggere).
let inflight: Promise<void> = Promise.resolve();
async function lookup(artist: string): Promise<string | null> {
  try {
    const r = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(artist)}&entity=musicArtist&limit=3`);
    if (r.ok) {
      const j = (await r.json()) as { results?: { artistName?: string; primaryGenreName?: string }[] };
      const res = j?.results ?? [];
      // Solo match esatto — il primo risultato a caso assegnava il genere di
      // un omonimo per sempre (parità PC). I crediti multipli li scala il
      // chiamante: qui si risolve solo cio che il catalogo conosce davvero.
      const pick = pickArtistMatch(res, artist, (x) => x.artistName);
      if (pick?.primaryGenreName) return String(pick.primaryGenreName).toLowerCase();
    }
  } catch { /* rete assente: resta null */ }
  return null;
}

// "Addestra" il genere di un artista: se non è già noto, lo cerca in
// background. Fire-and-forget per costruzione — mai await nel flusso utente.
export function primeSpillGenre(artist: string | undefined): void {
  const a = normText(artist ?? '');
  if (!a || a === 'sconosciuto' || a === 'importato') return;
  const c = load();
  if (c.has(a) || c.has(`mb:${a}`)) return;
  inflight = inflight.then(async () => {
    if (load().has(a)) return; // nel frattempo arrivato da un'altra via
    // Credito multiplo ("gemitaiz e carl brave"): il catalogo conosce i
    // singoli — il genere del primo artista vale per la traccia (parità PC).
    const names = [artist!, ...collabParts(artist!).slice(0, 1)];
    for (const n of names) {
      const g = await lookup(n);
      if (g) { load().set(a, g); save(); return; }
    }
    // Riserva MusicBrainz (~1 req/s: qui siamo già a ritmo umano)
    for (const n of names) {
      try {
        const r = await fetch(`https://musicbrainz.org/ws/2/artist/?query=${encodeURIComponent(`artist:"${n}"`)}&fmt=json&limit=1`);
        if (!r.ok) return;
        const j = (await r.json()) as { artists?: { name?: string; country?: string; tags?: { name?: string; count?: number }[] }[] };
        const art = pickArtistMatch(j?.artists ?? [], n, (x) => x.name);
        const tags = (art?.tags ?? [])
          .filter((t) => (t.count ?? 1) > 0)
          .sort((x, y) => (y.count ?? 1) - (x.count ?? 1))
          .map((t) => String(t.name ?? '').toLowerCase())
          .filter((t) => t && !isJunkTag(t));
        if (art?.country === 'IT' && !tags.includes('italian')) tags.push('italian');
        if (tags.length) { load().set(`mb:${a}`, tags.join('|')); save(); return; }
      } catch { /* */ }
    }
  }).catch(() => {});
}
