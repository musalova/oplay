// Memoria delle scalette servite — logica pura (testata in tests/station-hist.test.ts).
// È la risposta strutturale a "la stazione dà sempre gli stessi brani": il pool
// candidati è per lo più deterministico (stessi top Last.fm, stessi risultati
// YouTube a parità di query), quindi senza memoria ogni rigenerazione ripesca
// lo stesso set e lo shuffle lo solo rimescola. La storia dei brani serviti
// diventa esclusione alla generazione successiva — esplicita o in background —
// e la rotazione è vera. Se il pool di nicchia si esaurisce, il motore
// riammette i già-visti in coda (meglio una ripetizione di una scaletta vuota).
import type { TrackRef } from '../../shared/types';

// 160 = 8 scalette piene: a 80 (4 scalette) i brani della prima generazione
// cadevano fuori memoria già al quarto rigenera rapido e — essendo spesso i
// migliori del pool deterministico — rientravano in testa dominanti: il
// riciclo misurato su jazz (overlap 13-17/20 da gen4 in poi) era la memoria
// troppo corta, non la rotazione rotta. Su nicchie finite il riciclo resta
// possibile per costruzione, ma la distanza di ritorno si allunga oltre l'uso
// reale (nessuno rigenera 8 volte in una sitting — e nel frattempo chart e
// gusti evolvono).
export const STATION_HIST_CAP = 160;

export interface StationHistEntry { a: string; t: string }

export interface StationCachePayload { tracks: TrackRef[]; hist: StationHistEntry[] }

// Lettura tollerante: le righe scritte prima dell'evoluzione sono array nudi.
export function parseStationRow(json: string): StationCachePayload {
  const raw = JSON.parse(json) as unknown;
  if (Array.isArray(raw)) return { tracks: raw as TrackRef[], hist: [] };
  const o = raw as { tracks?: TrackRef[]; hist?: StationHistEntry[] };
  return { tracks: Array.isArray(o?.tracks) ? o.tracks : [], hist: Array.isArray(o?.hist) ? o.hist : [] };
}

const addk = (a: string, t: string): string => `${a.toLowerCase()}|${t.toLowerCase()}`;

// Fonde la storia precedente coi brani appena serviti: i nuovi vanno in coda
// (più recenti), un brano riservito si sposta in coda — resta escluso più a
// lungo. Dedup per artista/titolo case-insensitive, taglio ai più recenti.
export function mergeStationHist(prev: StationHistEntry[], served: TrackRef[], cap = STATION_HIST_CAP): StationHistEntry[] {
  const fresh = served.filter((x) => x.artist && x.title).map((x) => ({ a: x.artist, t: x.title }));
  const freshKeys = new Set(fresh.map((f) => addk(f.a, f.t)));
  const seen = new Set<string>();
  const merged = [...prev.filter((h) => h?.a && h?.t && !freshKeys.has(addk(h.a, h.t))), ...fresh]
    .filter((h) => { const k = addk(h.a, h.t); if (seen.has(k)) return false; seen.add(k); return true; });
  return merged.slice(-cap);
}

// Pseudo-riferimenti per il motore: bastano artist/title perché l'esclusione
// avviene su chiave base (e videoId quando presente — qui assente per scelta:
// un upload diverso della stessa canzone conta comunque come "già sentita").
export function histRefs(hist: StationHistEntry[]): TrackRef[] {
  return hist.filter((h) => h?.a && h?.t)
    .map((h) => ({ videoId: '', artist: h.a, title: h.t, source: 'ytmusic' as const }));
}
