import { describe, it, expect, vi, beforeAll } from 'vitest';
import { DatabaseSync } from 'node:sqlite';

// Aggregazione anno-in-musica su SQLite in-memory — stessa logica di
// listen-stats ma su confini assoluti di anno + extra narrativi.
const db = new DatabaseSync(':memory:');
db.exec(`
  CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, track_id INTEGER, artist TEXT, genre TEXT, type TEXT NOT NULL,
    ts INTEGER NOT NULL, user_id INTEGER NOT NULL DEFAULT 1, title TEXT, video_id TEXT, thumbnail TEXT,
    hour INTEGER, dow INTEGER, played_s INTEGER, duration_s INTEGER, eid TEXT);
  CREATE TABLE tracks (id INTEGER PRIMARY KEY, video_id TEXT, title TEXT, artist TEXT, genre TEXT, deleted_at INTEGER);
  CREATE TABLE playlists (id INTEGER PRIMARY KEY, user_id INTEGER);
  CREATE TABLE burned_cds (id INTEGER PRIMARY KEY, user_id INTEGER);
  CREATE TABLE taste_profile (kind TEXT, value TEXT, weight REAL DEFAULT 0, updated_at INTEGER, user_id INTEGER DEFAULT 1, PRIMARY KEY (kind,value,user_id));
  CREATE TABLE artist_genres (artist TEXT PRIMARY KEY, itunes TEXT, fetched_at INTEGER);
`);
vi.mock('../src/main/db', () => ({ getDb: () => db }));

const YEAR = 2026;
const T = (y: number, mo: number, d: number, h = 12, mi = 0): number => new Date(y, mo - 1, d, h, mi).getTime();
const ins = db.prepare(
  'INSERT INTO events (track_id, artist, genre, type, ts, user_id, title, video_id, thumbnail, hour, played_s) VALUES (?,?,?,?,?,?,?,?,?,?,?)');

beforeAll(() => {
  // Storia pre-anno: 'Artista Veterano' ascoltato nel 2025 — NON è scoperta del 2026
  ins.run(null, 'Artista Veterano', null, 'complete', T(2025, 11, 20, 20), 1, 'Vecchia', 'vidOld', null, 20, 200);
  // 2026: primo ascolto 10 gennaio — Artista Veterano
  ins.run(null, 'Artista Veterano', null, 'complete', T(YEAR, 1, 10, 20), 1, 'Prima Del Anno', 'vidP', 'thP', 20, 240);
  // scoperta del 2026: Artista Nuovo — 3 ascolti su 3 giorni consecutivi (streak)
  ins.run(null, 'Artista Nuovo', 'rock', 'complete', T(YEAR, 3, 5, 21), 1, 'Brano N', 'vidN', null, 21, 200);
  ins.run(null, 'Artista Nuovo', 'rock', 'complete', T(YEAR, 3, 5, 22), 1, 'Brano N2', 'vidN2', null, 22, 180); // 5 marzo: 380s totali — il picco
  ins.run(null, 'Artista Nuovo', 'rock', 'complete', T(YEAR, 3, 6, 21), 1, 'Brano N', 'vidN', null, 21, 200);
  ins.run(null, 'Artista Nuovo', 'rock', 'complete', T(YEAR, 3, 7, 22), 1, 'Brano N2', 'vidN2', null, 22, 150);
  // picco di ascolti il 5 marzo (200+200s quel giorno)
  // skip e like contati ma non plays
  ins.run(null, 'Artista Nuovo', 'rock', 'skip', T(YEAR, 3, 7, 22), 1, 'Brano N3', 'vidN3', null, 22, 10);
  ins.run(null, 'Artista Nuovo', null, 'like', T(YEAR, 3, 7, 22), 1, 'Brano N', 'vidN', null, 22, null);
  // notturno: un ascolto alle 2 di notte per la personalità oraria
  ins.run(null, 'Artista Nuovo', 'rock', 'partial', T(YEAR, 6, 1, 2), 1, 'Brano N', 'vidN', null, 2, 120);
  // artista iTunes-only: gli eventi non portano genere (streaming), la
  // attribuzione arriva dalla cache artist_genres — il contratto del
  // fallback che in produzione copre 531+ artisti
  ins.run(null, 'Artista Stream', null, 'complete', T(YEAR, 4, 2, 15), 1, 'Stream One', 'vidS1', null, 15, 300);
  ins.run(null, 'Artista Stream', null, 'complete', T(YEAR, 4, 3, 15), 1, 'Stream Two', 'vidS2', null, 15, 300);
  db.prepare('INSERT INTO artist_genres (artist, itunes, fetched_at) VALUES (?,?,?)').run('artista stream', 'hip-hop/rap', Date.now());
  // altro utente: mai contato
  ins.run(null, 'Artista Altro', null, 'complete', T(YEAR, 2, 1, 12), 2, 'X', 'vidX', null, 12, 999);
});

describe('yearReview — fallback genere iTunes', () => {
  it('attribuisce il genere dalla cache artist_genres quando gli eventi non lo portano', async () => {
    const { yearReview } = await import('../src/main/services/library');
    const r = yearReview(1, YEAR);
    const names = r.topGenres.map((g) => g.genre);
    expect(names).toContain('hip-hop/rap'); // Artista Stream — solo via iTunes
    expect(names).toContain('rock');        // Artista Nuovo — genere negli eventi
    const hh = r.topGenres.find((g) => g.genre === 'hip-hop/rap');
    expect(hh?.count).toBe(2);
  });
});

describe('yearReview — aggregazione anno in musica', () => {
  it('conta solo ascolti veri dell anno solare e del profilo', async () => {
    const { yearReview } = await import('../src/main/services/library');
    const r = yearReview(1, YEAR);
    expect(r.empty).toBe(false);
    // complete 4 + partial 1 = 5 plays; lo skip/like non contano; il 2025 escluso
    expect(r.plays).toBe(8);
    expect(r.completes).toBe(7);
    expect(r.skips).toBe(1);
    expect(r.likes).toBe(1);
    // minuti: (240+200+180+200+150+120+300+300)/60 = 1690/60 ≈ 28
    expect(r.minutes).toBe(28);
  });

  it('primo ascolto, picco, streak e scoperte', async () => {
    const { yearReview } = await import('../src/main/services/library');
    const r = yearReview(1, YEAR);
    expect(r.firstListen?.title).toBe('Prima Del Anno');
    expect(r.peakDay?.date).toBe(`${YEAR}-03-05`);
    expect(r.peakDay?.minutes).toBe(6); // 380s = 6.33 → 6
    expect(r.streakDays).toBe(3); // 5-6-7 marzo consecutivi
    // Artista Nuovo + Artista Stream scoperti nel 2026; Veterano no (c'era nel 2025)
    expect(r.discoveries).toBe(2);
    expect(r.topDiscovery).toBe('Artista Nuovo');
  });

  it('personalità oraria e confronto anno precedente', async () => {
    const { yearReview } = await import('../src/main/services/library');
    const r = yearReview(1, YEAR);
    expect(r.dayparts.night).toBe(2); // 120s = 2min alle 2 di notte
    expect(r.dayparts.evening).toBeGreaterThan(0); // le 20-22 sono sera
    // anno precedente: 200s nel 2025 → 3 minuti, 1 play
    expect(r.prevMinutes).toBe(3);
    expect(r.prevPlays).toBe(1);
  });

  it('anno senza dati: empty, niente confronto fasullo', async () => {
    const { yearReview } = await import('../src/main/services/library');
    const r = yearReview(1, 2024);
    expect(r.empty).toBe(true);
    expect(r.plays).toBe(0);
    expect(r.prevMinutes).toBeNull();
    expect(r.firstListen).toBeNull();
  });
});
