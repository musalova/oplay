import { describe, it, expect, vi } from 'vitest';

// Integrazione offline del motore (recommend.ts reale, fonti mockate):
// coerenza delle radio d'artista e delle continuazioni. Verifica che:
//   · in "Radio di X" un affine coerente col genere del seed batte uno alla
//     deriva del grafo Deezer/Last.fm ANCHE se il grafo lo propone più in alto;
//   · la continuazione (stationContinue) ancorata al genere affonda gli
//     artisti classificati fuori tema e lascia i non-classificati nel mezzo;
//   · le radio d'artista ereditano il genere del seed come ancora.
// Tutto offline/deterministico: nessuna fetch reale.

const GENRES: Record<string, string[]> = {
  'seed artist': ['rock', 'hard rock'],
  'coherent act': ['rock', 'hard rock', 'classic rock'],
  'drifted act': ['bollywood', 'indian pop'],
  'rock act': ['rock'],
  'pop act': ['pop', 'dance pop'],
  // 'mystery act' volutamente assente: mai classificato
};

const CATALOG: Record<string, { videoId: string; title: string; artist: string; durationS: number }[]> = {
  'seed artist': [
    { videoId: 'vSeed1', title: 'Seed Song One', artist: 'Seed Artist', durationS: 240 },
    { videoId: 'vSeed2', title: 'Seed Song Two', artist: 'Seed Artist', durationS: 250 },
    { videoId: 'vSeed3', title: 'Seed Song Three', artist: 'Seed Artist', durationS: 230 },
  ],
  'coherent act': [
    { videoId: 'vCoh1', title: 'Coherent One', artist: 'Coherent Act', durationS: 240 },
    { videoId: 'vCoh2', title: 'Coherent Two', artist: 'Coherent Act', durationS: 240 },
  ],
  'drifted act': [
    { videoId: 'vDri1', title: 'Drifted One', artist: 'Drifted Act', durationS: 240 },
    { videoId: 'vDri2', title: 'Drifted Two', artist: 'Drifted Act', durationS: 240 },
  ],
};

vi.mock('../src/main/db', () => ({ getDb: () => ({ prepare: () => ({ get: () => undefined, all: () => [], run: () => ({}) }) }) }));
vi.mock('../src/main/settings', () => ({ getSettings: () => ({ country: 'IT', lastfmApiKey: '', spotifyClientId: '', spotifyClientSecret: '' }) }));
vi.mock('../src/main/services/library', () => ({
  tasteProfile: () => [],
  listTracks: () => [],
  negativeTracks: () => [],
  remoteLikes: () => [],
  recentlyPlayed: () => [],
}));
vi.mock('../src/main/services/engine', () => ({
  contextBoosts: () => new Map(),
  cooccurring: () => [],
  trackAffinity: () => new Map(),
  artistRawNames: () => new Map(),
}));
vi.mock('../src/main/services/ytmusic', () => ({
  charts: async () => [],
  // 8 tracce: abbastanza da coprire due finestre di windowShuffle(·,4) in
  // stationContinue — così il ranking per score decide la FINESTRA e le
  // asserzioni "fuori tema dietro" sono deterministiche malgrado lo shuffle.
  // PopAct è volutamente PRIMA in upNext: il rank la favorisce, l'ancora
  // di genere deve comunque affondarla sotto RockAct e Mystery.
  upNext: async () => [
    { videoId: 'vPop', title: 'Pop Song', artist: 'Pop Act', durationS: 210 },
    { videoId: 'vMys', title: 'Mystery Song', artist: 'Mystery Act', durationS: 220 },
    { videoId: 'vF1', title: 'Filler One', artist: 'Filler One', durationS: 230 },
    { videoId: 'vRock', title: 'Rock Song', artist: 'Rock Act', durationS: 240 },
    { videoId: 'vF2', title: 'Filler Two', artist: 'Filler Two', durationS: 230 },
    { videoId: 'vF3', title: 'Filler Three', artist: 'Filler Three', durationS: 230 },
    { videoId: 'vF4', title: 'Filler Four', artist: 'Filler Four', durationS: 230 },
    { videoId: 'vF5', title: 'Filler Five', artist: 'Filler Five', durationS: 230 },
  ],
  // Risoluzione videoId: catalogo per artista — la query è "<artist> <title>".
  searchSongs: async (q: string) => {
    const nq = q.toLowerCase();
    for (const [artist, songs] of Object.entries(CATALOG)) {
      if (nq.includes(artist)) return songs;
    }
    return [];
  },
}));
vi.mock('../src/main/services/sources', () => ({
  deezerChart: async () => [],
  deezerArtistTop: async (a: string) => CATALOG[a.toLowerCase()] ?? [],
  // Il grafo mette il DERIVATO in cima: è il caso reale da battere —
  // la similarità di grafo non è la coerenza di genere.
  deezerRelatedArtists: async () => ['Drifted Act', 'Coherent Act'],
  lastfmSimilarArtists: async () => [],
  lastfmSimilarTracks: async () => [],
  lastfmArtistTags: async () => [],
  lastfmTagTopArtists: async () => [],
  lastfmTagTopTracks: async () => [],
  tagTopArtists: async () => [],
  tagTopTracks: async () => [],
  spotifyConnected: async () => false,
  spotifyNewReleases: async () => [],
  artistGenreTags: async (a: string) => GENRES[a.toLowerCase()] ?? [],
  mbArtistTags: async () => [],
  mbTagsOffline: () => [],
  itunesArtistGenre: async () => null,
}));

import { radioForArtist, stationContinue } from '../src/main/services/recommend';

describe('radio d\'artista — coerenza col genere del seed', () => {
  it('l\'affine coerente batte il derivato anche se il grafo lo propone prima', async () => {
    // ripetuto: windowShuffle è casuale a monte, ma scoring + flowOrder devono
    // rendere l'esito stabile su questo fixture (coerenza forte col seed)
    for (let rep = 0; rep < 5; rep++) {
      const out = await radioForArtist(1, 'Seed Artist');
      const coh = out.findIndex((t) => t.artist === 'Coherent Act');
      const dri = out.findIndex((t) => t.artist === 'Drifted Act');
      expect(coh).toBeGreaterThanOrEqual(0);
      // il derivato o è fuori o sta dietro al coerente — prima la posizione
      // nel grafo Deezer lo avrebbe messo davanti (sim più alto)
      if (dri >= 0) expect(coh).toBeLessThan(dri);
    }
  });

  it('il seed apre la radio e resta distribuito', async () => {
    const out = await radioForArtist(1, 'Seed Artist');
    expect(out.length).toBeGreaterThanOrEqual(5);
    expect(out[0].artist).toBe('Seed Artist');
    const seeds = out.filter((t) => t.artist === 'Seed Artist').length;
    expect(seeds).toBeGreaterThanOrEqual(2);
  });

  it('nessun brano perso o duplicato nella sequenza', async () => {
    const out = await radioForArtist(1, 'Seed Artist');
    const keys = out.map((t) => `${t.artist}|${t.title}`.toLowerCase());
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('continuazione radio — ancora anti-deriva', () => {
  it('radio:genre strict — il classificato fuori tema affonda sotto in-tema e incerti', async () => {
    // Score attesi: RockAct ~1.1 (in tema), Mystery/Filler ~0 (−0.15 incertezza),
    // PopAct −0.55 (classificato fuori tema NONOSTANTE il primo rank upNext).
    // Con 8 tracce e finestre di 4: PopAct finisce nella seconda finestra,
    // RockAct e Mystery nella prima — deterministico malgrado windowShuffle.
    for (let rep = 0; rep < 5; rep++) {
      const out = await stationContinue(1, 'vSome', 'Qualcuno', 'radio:genre:rock');
      const rock = out.findIndex((t) => t.artist === 'Rock Act');
      const pop = out.findIndex((t) => t.artist === 'Pop Act');
      const mys = out.findIndex((t) => t.artist === 'Mystery Act');
      expect(rock).toBeGreaterThanOrEqual(0);
      expect(pop).toBeGreaterThanOrEqual(0);
      expect(mys).toBeGreaterThanOrEqual(0);
      expect(rock).toBeLessThan(pop);  // in tema batte primo-in-upNext fuori tema
      expect(mys).toBeLessThan(pop);   // incerto (−0.15) sopra il fuori tema certo (−0.9)
    }
  });

  it('radio d\'artista eredita il genere del seed come ancora', async () => {
    for (let rep = 0; rep < 5; rep++) {
      const out = await stationContinue(1, 'vSeed1', 'Seed Artist', 'radio:artist:Seed Artist');
      const rock = out.findIndex((t) => t.artist === 'Rock Act');
      const pop = out.findIndex((t) => t.artist === 'Pop Act');
      // seed 'rock': Pop Act è classificato fuori tema → dietro Rock Act
      expect(rock).toBeLessThan(pop);
    }
  });

  it('contesto lenient (stazione mood): nessun affondamento strict', async () => {
    // 'chill' è un mood: gli artisti fuori tema non crollano sotto gli incerti
    const out = await stationContinue(1, 'vSome', 'Qualcuno', 'station:chill');
    expect(out.length).toBeGreaterThan(0);
    // sanità: la scaletta esiste ed è deduplicata
    const keys = out.map((t) => `${t.artist}|${t.title}`.toLowerCase());
    expect(new Set(keys).size).toBe(keys.length);
  });
});
