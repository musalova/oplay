import { describe, expect, it } from 'vitest';
import { parseStationRow, mergeStationHist, histRefs, STATION_HIST_CAP } from '../src/main/services/stationHist';
import type { TrackRef } from '../src/shared/types';

const ref = (artist: string, title: string, videoId = ''): TrackRef => ({ videoId, artist, title, source: 'ytmusic' });

describe('stationHist — memoria scalette servite', () => {
  it('legge le righe legacy (array nudo) e quelle nuove ({v,tracks,hist})', () => {
    const legacy = parseStationRow(JSON.stringify([ref('A', 'X')]));
    expect(legacy.tracks).toHaveLength(1);
    expect(legacy.hist).toHaveLength(0);
    const modern = parseStationRow(JSON.stringify({ v: 1, tracks: [ref('A', 'X')], hist: [{ a: 'B', t: 'Y' }] }));
    expect(modern.tracks).toHaveLength(1);
    expect(modern.hist).toEqual([{ a: 'B', t: 'Y' }]);
  });

  it('i brani serviti entrano nella storia in coda (più recenti)', () => {
    const hist = mergeStationHist([], [ref('Prospa', 'Free Your Mind'), ref('KREAM', 'Arrival')]);
    expect(hist).toEqual([{ a: 'Prospa', t: 'Free Your Mind' }, { a: 'KREAM', t: 'Arrival' }]);
  });

  it('un brano riservito si sposta in coda: resta escluso più a lungo', () => {
    const start = mergeStationHist([], [ref('A', 'X'), ref('B', 'Y'), ref('C', 'Z')]);
    const after = mergeStationHist(start, [ref('A', 'X')]);
    expect(after.map((h) => h.a)).toEqual(['B', 'C', 'A']);
  });

  it('dedup case-insensitive: la stessa canzone non occupa due posizioni di storia', () => {
    const hist = mergeStationHist([{ a: 'Prospa', t: 'Free Your Mind' }], [ref('prospa', 'free your mind')]);
    expect(hist).toHaveLength(1);
  });

  it('il cap taglia i più vecchi: la storia resta una finestra recente', () => {
    let hist: { a: string; t: string }[] = [];
    for (let i = 0; i < STATION_HIST_CAP + 20; i++) hist = mergeStationHist(hist, [ref('Art', 'Song' + i)]);
    expect(hist).toHaveLength(STATION_HIST_CAP);
    expect(hist[0].t).toBe('Song20'); // i primi 20 sono usciti dalla finestra
    expect(hist.at(-1)?.t).toBe('Song' + (STATION_HIST_CAP + 19));
  });

  it('righe corrotte non rompono la scrittura: voci senza artista/titolo scartate', () => {
    const hist = mergeStationHist([{ a: '', t: 'X' } as never, { a: 'B', t: 'Y' }], [ref('C', 'Z')]);
    expect(hist).toEqual([{ a: 'B', t: 'Y' }, { a: 'C', t: 'Z' }]);
  });

  it('histRefs produce riferimenti usabili dal motore (artist/title, niente videoId)', () => {
    const refs = histRefs([{ a: 'Prospa', t: 'Free Your Mind' }]);
    expect(refs).toHaveLength(1);
    expect(refs[0].artist).toBe('Prospa');
    expect(refs[0].videoId).toBe('');
  });
});
