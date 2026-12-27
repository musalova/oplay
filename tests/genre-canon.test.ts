import { describe, it, expect, vi } from 'vitest';

// Regressione: i temi con punteggiatura ('k-pop', 'post-punk', 'hip-hop/rap')
// venivano confrontati grezzi contro tag normalizzati e non collimavano MAI —
// il gate bocciava proprio gli artisti del genere richiesto.
const PRIMARY: Record<string, string> = {
  bts: 'k-pop', blackpink: 'k-pop', twice: 'k-pop', marracash: 'hip-hop/rap', tedua: 'hip-hop/rap',
  sfera: 'hip-hop/rap', 'dua lipa': 'pop', elisa: 'pop',
};
const names = Object.keys(PRIMARY);
vi.mock('../src/main/db', () => ({ getDb: () => ({ prepare: () => ({ get: () => undefined, all: () => [], run: () => ({}) }) }) }));
vi.mock('../src/main/settings', () => ({ getSettings: () => ({ country: 'IT' }) }));
vi.mock('../src/main/services/library', () => ({
  tasteProfile: () => [], listTracks: () => [], negativeTracks: () => [], remoteLikes: () => [], recentlyPlayed: () => [],
}));
vi.mock('../src/main/services/ytmusic', () => ({
  upNext: async () => [], charts: async () => [],
  searchSongs: async () => names.flatMap((a) => [1, 2, 3, 4].map((i) => ({ videoId: `${a}${i}`, title: `Brano ${a} ${i}`, artist: a, durationS: 200 }))),
}));
vi.mock('../src/main/services/sources', () => ({
  deezerChart: async () => [], deezerArtistTop: async () => [], deezerRelatedArtists: async () => [],
  lastfmSimilarArtists: async () => [], lastfmSimilarTracks: async () => [], tagTopArtists: async () => [], tagTopTracks: async () => [],
  spotifyConnected: async () => false, spotifyNewReleases: async () => [],
  artistGenreTags: async (a: string) => (PRIMARY[a] ? [PRIMARY[a]] : []),
  mbTagsOffline: () => [], itunesArtistGenre: async (a: string) => PRIMARY[a] ?? null,
}));
import { stationTracks, radioForGenre } from '../src/main/services/recommend';

const artistsOf = (l: { artist: string }[]) => [...new Set(l.map((t) => t.artist))].sort();
describe('fedeltà dei temi con punteggiatura', () => {
  it('la stazione K-pop contiene gli artisti k-pop, non il pop generico', async () => {
    expect(artistsOf(await stationTracks(1, 'kpop'))).toEqual(['blackpink', 'bts', 'twice']);
  });
  it.each(['hip-hop/rap', 'hip hop', 'Hip-Hop'])('Radio "%s" contiene gli artisti rap', async (tag) => {
    expect(artistsOf(await radioForGenre(1, tag))).toEqual(['marracash', 'sfera', 'tedua']);
  });
});
