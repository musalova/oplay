import { describe, it, expect } from 'vitest';
import { collabParts, genreKey, genreLabel, isJunkTag, pickArtistMatch } from '../src/shared/taste';

// Primitive del motore dei generi sui casi misurati nel profilo reale:
// frammentazione delle chiavi, crediti multipli irrisolvibili, spazzatura
// del wiki MusicBrainz, omonimi dei cataloghi.

describe('genreKey — chiave canonica dei generi', () => {
  it('i tre frammenti misurati in produzione sono una chiave sola', () => {
    expect(genreKey('Hip-Hop/Rap')).toBe(genreKey('hip hop'));
    expect(genreKey('hip-hop')).toBe(genreKey('hip hop'));
    expect(genreKey('rap')).toBe(genreKey('hip hop'));
  });
  it('i sottogeneri restano sé stessi', () => {
    expect(genreKey('trap')).toBe('trap');
    expect(genreKey('deep house')).toBe('deep house');
    expect(genreKey('hard rock')).toBe('hard rock');
    expect(genreKey('italian trap')).toBe('italian trap');
  });
  it('sigle e varianti di scrittura', () => {
    expect(genreKey('R&B')).toBe(genreKey('rnb'));
    expect(genreKey('K-Pop')).toBe(genreKey('kpop'));
    expect(genreKey('música tropical')).toBe(genreKey('latin music'));
  });
  it('le etichette tornano leggibili', () => {
    expect(genreLabel(genreKey('R&B'))).toBe('r&b');
    expect(genreLabel(genreKey('k-pop'))).toBe('k-pop');
  });
  it('le forme lunghe dei wiki e i decenni convergono', () => {
    // 'trap music' è il tag MusicBrainz canonico della scena — senza alias
    // restava un frammento separato da 'trap' (misurato nei chip reali).
    expect(genreKey('trap music')).toBe('trap');
    expect(genreKey('house music')).toBe('house');
    // Le stazioni anni2000/2010 cercano la forma lunga: i tag Last.fm brevi
    // non le incontravano mai.
    expect(genreKey('00s')).toBe(genreKey('2000s'));
    expect(genreKey('10s')).toBe(genreKey('2010s'));
    expect(genreKey('1990s')).toBe(genreKey('90s'));
  });
});

describe('collabParts — crediti multipli', () => {
  it('i casi reali del profilo', () => {
    expect(collabParts('Gemitaiz e Carl Brave')).toEqual(['Gemitaiz', 'Carl Brave']);
    expect(collabParts('Anyma, Parisi')).toEqual(['Anyma', 'Parisi']);
    expect(collabParts('Fred De Palma, Anitta, Emis Killa')).toEqual(['Fred De Palma', 'Anitta', 'Emis Killa']);
    expect(collabParts('Zen/it, Backtomars')).toEqual(['Zen/it', 'Backtomars']);
  });
  it('le band con la virgola nel nome non si spezzano inutilmente: è compito del catalogo conoscerle', () => {
    // Earth, Wind & Fire SI spezza (il catalogo la conosce intera e il match
    // esatto del nome intero vince sempre prima del ripiego) — ma il ripiego
    // non deve mai partire per nomi singoli.
    expect(collabParts('Vasco Rossi')).toEqual([]);
    expect(collabParts('Simon & Garfunkel')).toEqual(['Simon', 'Garfunkel']);
  });
});

describe('pickArtistMatch — mai il genere di un omonimo', () => {
  it('il caso george reynold: nessun match esatto = nessun genere', () => {
    const res = [{ artistName: 'George Reynolds' }, { artistName: 'George Reynolds Trio' }];
    expect(pickArtistMatch(res, 'george reynold', (x) => x.artistName)).toBeUndefined();
  });
  it('match esatto anche se non primo nella lista', () => {
    const res = [{ artistName: 'Sofiya Nzau' }, { artistName: 'ZERB' }];
    expect(pickArtistMatch(res, 'zerb', (x) => x.artistName)?.artistName).toBe('ZERB');
  });
  it('il credito multiplo trova il membro in ordine', () => {
    const res = [{ artistName: 'Jason Derulo' }, { artistName: 'DJ Goja' }];
    expect(pickArtistMatch(res, 'dj goja jason derulo melody', (x) => x.artistName)).toBeUndefined();
    const res2 = [{ artistName: 'DJ Goja' }, { artistName: 'Jason Derulo' }];
    expect(pickArtistMatch(res2, 'DJ Goja & Jason Derulo', (x) => x.artistName)?.artistName).toBe('DJ Goja');
  });
});

describe('isJunkTag — la spazzatura del wiki misurata in produzione', () => {
  it.each(['amici 23', 'cd', 'tracks', 'seen live', 'band', 'political', 'eurovision 2023 artists', 'original songs', 'holiday'])(
    '%s è spazzatura', (t) => expect(isJunkTag(t)).toBe(true));
  it.each(['techno', 'hip hop', '80s', 'synthwave', 'italian', 'deep house', 'k-pop'])(
    '%s è un genere vero', (t) => expect(isJunkTag(t)).toBe(false));
});
