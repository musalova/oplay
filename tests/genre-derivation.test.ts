import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { genreKey as genreKeyOf } from '../src/shared/taste';

// Regressione (misurata sul profilo reale): 1176 righe artista e UNA sola
// riga genere — lo spillover incrementale impara solo se il genere è noto
// nell'istante del gesto, quindi mesi di ascolti a cache fredda non sono
// mai arrivati ai generi. La derivazione in lettura ricostruisce il profilo
// dai pesi artista × genere noto OGGI. Inoltre: chiavi frammentate che si
// incontrano ('hip-hop/rap' = 'hip hop'), spazzatura MusicBrainz filtrata,
// crediti multipli risolti dal primo artista.

const db = new DatabaseSync(':memory:');
db.exec(`
  CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, track_id INTEGER, artist TEXT, genre TEXT, type TEXT NOT NULL,
    ts INTEGER NOT NULL, user_id INTEGER NOT NULL DEFAULT 1, title TEXT, video_id TEXT, thumbnail TEXT,
    hour INTEGER, dow INTEGER, played_s INTEGER, duration_s INTEGER, eid TEXT);
  CREATE TABLE taste_profile (kind TEXT, value TEXT, weight REAL DEFAULT 0, updated_at INTEGER, user_id INTEGER DEFAULT 1, PRIMARY KEY (kind,value,user_id));
  CREATE TABLE artist_cooc (user_id INTEGER, a TEXT, b TEXT, n INTEGER DEFAULT 1, ts INTEGER, PRIMARY KEY (user_id,a,b));
  CREATE TABLE usage (user_id INTEGER, name TEXT, n INTEGER DEFAULT 1, ts INTEGER, PRIMARY KEY (user_id,name));
  CREATE TABLE tracks (id INTEGER PRIMARY KEY, video_id TEXT, title TEXT, artist TEXT, genre TEXT, deleted_at INTEGER);
  CREATE TABLE artist_genres (artist TEXT PRIMARY KEY, itunes TEXT, mb TEXT, fetched_at INTEGER);
  CREATE TABLE artist_tags (artist TEXT PRIMARY KEY, tags TEXT, fetched_at INTEGER);
`);

vi.mock('../src/main/db', () => ({ getDb: () => db }));
vi.mock('../src/main/settings', () => ({ getSettings: () => ({ country: 'IT' }) }));
vi.mock('../src/main/services/ytmusic', () => ({ charts: async () => [] }));
vi.mock('../src/main/services/sources', () => ({
  deezerChart: async () => [],
  deezerArtistTop: async () => [],
  itunesArtistGenre: async () => null,
  lastfmArtistTags: async () => [],
  artistGenreTags: async () => [],
}));

// genreKnowledge è memoizzata 60s a livello di modulo (è sul cammino caldo):
// tra un test e l'altro il modulo va ricaricato o la cache sopravvive al wipe.
let library: typeof import('../src/main/services/library');

const putArtist = (u: number, name: string, weight: number) =>
  db.prepare("INSERT OR REPLACE INTO taste_profile (kind,value,weight,updated_at,user_id) VALUES ('artist',?,?,?,?)")
    .run(name, weight, Date.now(), u);
const putGenreCache = (artist: string, itunes: string | null, mb: string | null) =>
  db.prepare('INSERT OR REPLACE INTO artist_genres (artist,itunes,mb,fetched_at) VALUES (?,?,?,?)')
    .run(artist, itunes, mb, Date.now());

beforeEach(async () => {
  vi.resetModules();
  library = await import('../src/main/services/library');
  db.exec('DELETE FROM events; DELETE FROM taste_profile; DELETE FROM artist_cooc; DELETE FROM tracks; DELETE FROM artist_genres; DELETE FROM artist_tags');
  vi.clearAllMocks();
});

describe('derivazione dei generi in lettura (library.tasteProfile)', () => {
  it('il genere emerge dal peso degli artisti anche senza righe tag registrate', () => {
    putArtist(1, 'Marracash', 100);
    putGenreCache('marracash', 'hip-hop/rap', null);
    const tags = library.tasteProfile(1, 'tag');
    const hip = tags.find((r) => r.value === 'hip hop');
    expect(hip).toBeDefined();
    expect(hip!.weight).toBeCloseTo(100 * 0.35, 3);
  });

  it('le chiavi frammentate si incontrano: hip-hop/rap registrato + hip hop derivato', () => {
    putArtist(1, 'Marracash', 100);
    putGenreCache('marracash', 'hip-hop/rap', null);
    // Riga legacy registrata col vecchio nome iTunes — stessa famiglia, chiave diversa.
    db.prepare("INSERT INTO taste_profile (kind,value,weight,updated_at,user_id) VALUES ('tag','hip-hop',5,?,1)").run(Date.now());
    const tags = library.tasteProfile(1, 'tag');
    // Il derivato SOSTITUISCE il registrato sulla stessa chiave canonica: una sola voce.
    expect(tags.filter((r) => r.value === 'hip hop').length).toBe(1);
    expect(tags.find((r) => r.value === 'hip hop')!.weight).toBeCloseTo(35, 3);
    expect(tags.some((r) => /hip-hop/i.test(r.value))).toBe(false);
  });

  it('iTunes e MusicBrainz si completano: il primario più la scena', () => {
    putArtist(1, 'Annalisa', 60);
    putGenreCache('annalisa', 'pop', 'pop|italian|dance pop');
    const keys = library.tasteProfile(1, 'tag').map((r) => r.value);
    expect(keys).toContain('pop');
    expect(keys).toContain('italian');
  });

  it('la spazzatura del wiki non diventa un genere del gusto', () => {
    putArtist(1, 'Artista X', 50);
    putGenreCache('artista x', null, 'pop|amici 23|cd|seen live|eurovision 2023 artists');
    const keys = library.tasteProfile(1, 'tag').map((r) => r.value);
    expect(keys).toContain('pop');
    expect(keys).not.toContain('amici 23');
    expect(keys).not.toContain('cd');
    expect(keys).not.toContain('seen live');
    expect(keys.some((k) => k.includes('2023'))).toBe(false);
  });

  it('il credito multiplo deriva dal genere del primo artista', () => {
    putArtist(1, 'Gemitaiz e Carl Brave', 35);
    putGenreCache('gemitaiz', 'hip-hop/rap', null);
    const hip = library.tasteProfile(1, 'tag').find((r) => r.value === 'hip hop');
    expect(hip).toBeDefined();
    expect(hip!.weight).toBeCloseTo(35 * 0.35, 3);
  });

  it('il peso negativo (skip) sottrae dal genere', () => {
    putArtist(1, 'Kettama', -10);
    putGenreCache('kettama', 'techno', null);
    const techno = library.tasteProfile(1, 'tag').find((r) => r.value === 'techno');
    expect(techno!.weight).toBeLessThan(0);
  });

  it('il registrato sopravvive dove nessun artista copre quella chiave', () => {
    db.prepare("INSERT INTO taste_profile (kind,value,weight,updated_at,user_id) VALUES ('tag','bossa nova',4,?,1)").run(Date.now());
    const keys = library.tasteProfile(1, 'tag').map((r) => r.value);
    expect(keys).toContain('bossa nova');
  });

  it('il genere ID3 di maggioranza della libreria entra nella conoscenza', () => {
    putArtist(1, 'Artista Libreria', 40);
    for (let i = 1; i <= 3; i++)
      db.prepare('INSERT INTO tracks (id,video_id,title,artist,genre) VALUES (?,?,?,?,?)').run(i, `v${i}`, `t${i}`, 'Artista Libreria', 'synthwave');
    const keys = library.tasteProfile(1, 'tag').map((r) => r.value);
    expect(keys).toContain('synthwave');
  });

  it('invariante "un segnale conta una volta": la riga genre coperta dalla derivazione sparisce', () => {
    putArtist(1, 'Marracash', 100);
    putGenreCache('marracash', 'hip-hop/rap', null);
    // Riga kind='genre' scritta dallo spillover ID3 degli stessi ascolti:
    // se restasse, l'affinità conterebbe la chiave due volte (1.0 + 0.6).
    db.prepare("INSERT INTO taste_profile (kind,value,weight,updated_at,user_id) VALUES ('genre','Hip-Hop/Rap',30,?,1)").run(Date.now());
    const genres = library.tasteProfile(1, 'genre');
    expect(genres.some((r) => genreKeyOf(r.value) === 'hip hop')).toBe(false);
    // …mentre la dimensione tag porta il derivato una volta sola.
    const tags = library.tasteProfile(1, 'tag');
    expect(tags.filter((r) => r.value === 'hip hop').length).toBe(1);
  });

  it('la riga genre NON coperta dalla derivazione sopravvive (canonizzata)', () => {
    // Artista senza genere noto ai cataloghi: lo spillover ID3 registrato è
    // l'unica fonte — non c'è derivazione che possa sostituirlo.
    putArtist(1, 'Artista Senza Catalogo', 50);
    db.prepare("INSERT INTO taste_profile (kind,value,weight,updated_at,user_id) VALUES ('genre','Hip-Hop/Rap',7,?,1)").run(Date.now());
    const genres = library.tasteProfile(1, 'genre');
    const hip = genres.find((r) => genreKeyOf(r.value) === 'hip hop');
    expect(hip).toBeDefined();
    expect(hip!.weight).toBeCloseTo(7, 3);
  });

  it('exportGenreKnowledge porta al telefono solo i positivi, in forma compatta', () => {
    putGenreCache('marracash', 'hip-hop/rap', 'hip hop|trap');
    putGenreCache('senza esito', '', null);
    const rows = library.exportGenreKnowledge();
    const hit = rows.find(([a]) => a === 'marracash');
    expect(hit).toEqual(['marracash', 'hip-hop/rap', 'hip hop|trap']);
    expect(rows.some(([a]) => a === 'senza esito')).toBe(false); // i negativi non viaggiano
  });
});
