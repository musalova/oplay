import { describe, it, expect, vi, beforeEach } from 'vitest';

// Parità telefono della derivazione dei generi (PC: derivedGenreTaste in
// library.ts): lo spillover incrementale impara solo se il genere era noto al
// momento del gesto — gli ascolti a cache fredda non arrivavano mai ai generi.
// Il telefono ricalcola in lettura da cache generi condivisa (iTunes/MB) e
// genere ID3 della libreria cachata, con crediti multipli e spazzatura filtrata.

vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('rete assente (test)'); }));

const data = new Map<string, string>();
const g = globalThis as Record<string, unknown>;
g.localStorage = {
  getItem: (k: string) => (data.has(k) ? data.get(k)! : null),
  setItem: (k: string, v: string) => { data.set(k, String(v)); },
  removeItem: (k: string) => { data.delete(k); },
  clear: () => data.clear(),
};

// spillGenres/offlineRec tengono la mappa generi in memoria a livello di
// modulo (come in produzione): ogni caso riparte da moduli freschi.
const load = async () => {
  vi.resetModules();
  return (await import('../src/renderer/src/offlineRec')).derivedGenreWeightsOffline;
};

const seedArtists = (rows: { value: string; weight: number }[]) => {
  data.set('mh-taste-cache:u1:artist', JSON.stringify({
    at: Date.now(),
    rows: rows.map((r) => ({ kind: 'artist', value: r.value, weight: r.weight })),
  }));
};
const seedGenres = (map: Record<string, string>) => {
  data.set('mh-itunes-genres:u1', JSON.stringify(map));
  data.set('mh-itunes-genres-ver:u1', '2'); // semi = cache post-migrazione
};

beforeEach(() => data.clear());

describe('derivazione generi offline — parità col PC', () => {
  it('il genere emerge dal peso degli artisti × cache iTunes/MB', async () => {
    seedArtists([{ value: 'Marracash', weight: 100 }]);
    seedGenres({ 'marracash': 'hip-hop/rap' });
    const w = (await load())();
    expect(w.get('hip hop')).toBeCloseTo(35, 3);
  });

  it('le chiavi frammentate convergono sulla canonica', async () => {
    seedArtists([{ value: 'Marracash', weight: 100 }, { value: 'Sfera Ebbasta', weight: 50 }]);
    seedGenres({ 'marracash': 'hip-hop/rap', 'sfera ebbasta': 'hip hop' });
    const w = (await load())();
    expect(w.get('hip hop')).toBeCloseTo(52.5, 3); // (100+50) × 0.35 su una chiave sola
  });

  it('il credito multiplo deriva dal primo artista', async () => {
    seedArtists([{ value: 'Gemitaiz e Carl Brave', weight: 35 }]);
    seedGenres({ 'gemitaiz': 'hip-hop/rap' });
    expect((await load())().get('hip hop')).toBeCloseTo(12.25, 3);
  });

  it('la spazzatura del wiki non passa (forma MusicBrainz a pipe)', async () => {
    seedArtists([{ value: 'Artista X', weight: 50 }]);
    seedGenres({ 'mb:artista x': 'pop|amici 23|cd|seen live' });
    const w = (await load())();
    expect(w.get('pop')).toBeCloseTo(17.5, 3);
    expect(w.has('amici 23')).toBe(false);
    expect(w.has('cd')).toBe(false);
  });

  it('il genere ID3 della libreria cachata entra nella conoscenza', async () => {
    seedArtists([{ value: 'Artista Libreria', weight: 40 }]);
    data.set('mh-lib-cache:u1', JSON.stringify([
      { artist: 'Artista Libreria', genre: 'Synthwave', title: 'a', videoId: 'x' },
    ]));
    expect((await load())().get('synthwave')).toBeCloseTo(14, 3);
  });

  it('il peso negativo sottrae dal genere', async () => {
    seedArtists([{ value: 'Kettama', weight: -10 }]);
    seedGenres({ 'kettama': 'techno' });
    expect((await load())().get('techno')).toBeLessThan(0);
  });

  it('iTunes e MusicBrainz si uniscono: il primario più la nazionalità', async () => {
    // Parità col PC: 'italian' sta solo in MB — senza l'unione la stazione
    // italiana restava più debole sul telefono per ogni artista con entrambe
    // le fonti (tutti gli italiani famosi).
    seedArtists([{ value: 'Annalisa', weight: 60 }]);
    seedGenres({ 'annalisa': 'pop', 'mb:annalisa': 'pop|italian|dance pop' });
    const w = (await load())();
    expect(w.get('pop')).toBeCloseTo(21, 3);
    expect(w.get('italian')).toBeCloseTo(21, 3);
  });

  it('artista ignoto ai cataloghi: nessun genere, nessun rumore', async () => {
    seedArtists([{ value: 'Sconosciuto Totale', weight: 80 }]);
    expect((await load())().size).toBe(0);
  });

  it('la conoscenza del PC si fonde nella cache: la derivazione la vede subito', async () => {
    // Il canale lib:genreknow porta le centinaia di artisti risolti dal PC:
    // senza la fusione la derivazione telefono restava muta anche a PC caldo.
    seedArtists([{ value: 'Marracash', weight: 90 }, { value: 'Annalisa', weight: 60 }]);
    const { gcMergePc } = await import('../src/renderer/src/spillGenres');
    gcMergePc([
      ['marracash', 'hip-hop/rap', 'hip hop|italian hip hop|trap'],
      ['annalisa', 'pop', 'pop|italian|dance pop'],
      ['artista non nel profilo', 'rock', ''],
    ]);
    const w = (await load())();
    expect(w.get('hip hop')).toBeCloseTo(31.5, 3);
    expect(w.get('italian')).toBeCloseTo(21, 3);
    expect(w.has('rock')).toBe(false); // conosciuto ma senza peso: niente rumore
  });

  it('la migrazione v2 azzera la cache pre-match-esatto una sola volta', async () => {
    // Cache legacy senza marcatore di versione = avvelenata dai lookup a
    // primo-risultato: si azzera e riparte pulita (cache per costruzione).
    data.set('mh-itunes-genres:u1', JSON.stringify({ 'george reynold': 'christianity' }));
    seedArtists([{ value: 'George Reynold', weight: 30 }]);
    expect((await load())().has('christianity')).toBe(false);
    expect(data.get('mh-itunes-genres-ver:u1')).toBe('2');
  });

  it('il PC vince sui conflitti: la sua cache è quella verificata col match esatto', async () => {
    seedGenres({ 'marracash': 'christianity' }); // residuo avvelenato post-wipe non può esistere, ma il contratto è esplicito
    const { gcMergePc } = await import('../src/renderer/src/spillGenres');
    gcMergePc([['marracash', 'hip-hop/rap', '']]);
    seedArtists([{ value: 'Marracash', weight: 40 }]);
    expect((await load())().get('hip hop')).toBeCloseTo(14, 3);
  });
});
