import { describe, expect, it } from 'vitest';
import { primaryArtistOf, trackLooseKey } from '../src/shared/taste';

describe('trackLooseKey — dedup lasca scalette (primary artist + titolo base)', () => {
  it('stessa canzone con e senza featuring: UNA chiave', () => {
    expect(trackLooseKey('Prospa', 'Free Your Mind'))
      .toBe(trackLooseKey('Prospa, Cloonee, Sybil', 'Free Your Mind'));
  });
  it('il titolo base ignora parentesi e remaster come la chiave fuzzy dei gusti', () => {
    expect(trackLooseKey('A', 'Song (feat. B)'))
      .toBe(trackLooseKey('A', 'Song - Remastered 2011'));
  });
  it('artisti primari diversi = canzoni diverse anche a parità di titolo', () => {
    expect(trackLooseKey('A', 'Song')).not.toBe(trackLooseKey('B', 'Song'));
  });
  it('"&" non separa: Simon & Garfunkel sono UN artista (normText rimuove & ma non spezza)', () => {
    expect(primaryArtistOf('Simon & Garfunkel')).toBe(primaryArtistOf('Simon & Garfunkel'));
    expect(primaryArtistOf('Simon & Garfunkel')).toBe('simon garfunkel');
    expect(primaryArtistOf('Prospa, Cloonee, Sybil')).toBe('prospa');
  });
  it('ordinamento comma-variato NON collassa (limite noto e accettato)', () => {
    expect(trackLooseKey('Cloonee, Prospa', 'X')).not.toBe(trackLooseKey('Prospa, Cloonee', 'X'));
  });
});
