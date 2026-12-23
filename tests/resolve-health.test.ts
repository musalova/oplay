import { describe, it, expect, beforeEach, vi } from 'vitest';

// Circuit breaker delle risoluzioni (resolveHealth): in pausa dopo 5
// fallimenti consecutivi, sblocco al primo successo. Il batch di
// resolveVideoIds non deve partire quando il breaker è scattato —
// martellare durante un tarpit lo alimenta.

// Il modulo tiene stato interno: reimport fresco a ogni test via resetModules
async function fresh() {
  vi.resetModules();
  return import('../src/main/services/resolveHealth');
}

describe('resolveHealth — circuit breaker risoluzioni', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('sotto soglia non scatta; al 5° fallimento di fila va in pausa', async () => {
    const m = await fresh();
    for (let i = 0; i < 4; i++) m.noteResolveOutcome(false);
    expect(m.resolutionsPaused()).toBe(false);
    m.noteResolveOutcome(false);
    expect(m.resolutionsPaused()).toBe(true);
    expect(m.breakerState().pausedForMs).toBeGreaterThan(9 * 60_000);
  });

  it('un successo resetta la serie — errori sparsi non scattano', async () => {
    const m = await fresh();
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 4; i++) m.noteResolveOutcome(false);
      m.noteResolveOutcome(true); // la rete ha risposto: serie azzerata
    }
    expect(m.resolutionsPaused()).toBe(false);
  });

  it('il successo dopo la pausa riporta il conteggio a zero', async () => {
    const m = await fresh();
    for (let i = 0; i < 6; i++) m.noteResolveOutcome(false);
    expect(m.resolutionsPaused()).toBe(true);
    m.noteResolveOutcome(true);
    expect(m.breakerState().consecFails).toBe(0);
    // La pausa resta fino a scadenza naturale (non si riapre a metà),
    // ma la serie riparte pulita per il prossimo ciclo.
    for (let i = 0; i < 4; i++) m.noteResolveOutcome(false);
    expect(m.breakerState().consecFails).toBe(4);
  });
});

describe('resolveVideoIds — rispetto del breaker', () => {
  it('in pausa il batch non parte: zero ricerche, candidati irrisolti', async () => {
    vi.resetModules();
    vi.doMock('../src/main/services/resolveHealth', () => ({
      noteResolveOutcome: () => {},
      resolutionsPaused: () => true,
    }));
    vi.doMock('../src/main/db', () => ({
      getDb: () => ({
        prepare: () => ({ get: () => undefined, all: () => [], run: () => ({}) }),
      }),
    }));
    vi.doMock('../src/main/settings', () => ({ getSettings: () => ({ country: 'IT', lastfmApiKey: '' }) }));
    let searches = 0;
    vi.doMock('../src/main/services/ytmusic', () => ({
      searchSongs: async () => { searches++; return []; },
      upNext: async () => [],
      charts: async () => [],
    }));
    vi.doMock('../src/main/services/sources', () => ({
      deezerArtistTop: async () => [], itunesGenre: async () => null,
      lastfmSimilar: async () => [], deezerSimilar: async () => [],
      mbGenre: async () => null, spotifyArtistTop: async () => [],
    }));
    vi.doMock('../src/main/services/library', () => ({
      tasteProfile: () => [], listTracks: () => [], negativeTracks: () => [],
      remoteLikes: () => [], recentlyPlayed: () => [],
    }));
    const { resolveVideoIds } = await import('../src/main/services/recommend');
    const cands = [
      { key: 'a|x', artist: 'A', title: 'X', sources: new Set(['t']) },
      { key: 'b|y', artist: 'B', title: 'Y', sources: new Set(['t']) },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ] as any[];
    await resolveVideoIds(cands, 10, 5000);
    expect(searches).toBe(0); // nessuna ricerca partita: il breaker ha chiuso
    expect(cands.every((c) => !c.videoId)).toBe(true);
  });
});
