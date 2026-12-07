import { describe, it, expect } from 'vitest';
import { flowOrder, tagOverlap, tagsCollide, themeAnchorDelta, UMBRELLA_TAGS } from '../src/shared/taste';

// Test di contratto delle primitive di coerenza condivise PC↔telefono
// (shared/taste.ts — NON mirror: sono le funzioni vere di produzione).
// Coprono: sequenza coerente delle scalette (flowOrder), sovrapposizione di
// genere (tagOverlap/tagsCollide) e ancora anti-deriva delle continuazioni
// (themeAnchorDelta). Regressione introdotta col passaggio coerenza scalette.

describe('tagsCollide — copertura tag non uniformi', () => {
  it('match esatto e substring in entrambe le direzioni', () => {
    expect(tagsCollide('italian trap', 'trap')).toBe(true);
    expect(tagsCollide('trap', 'italian trap')).toBe(true);
    expect(tagsCollide('rock', 'rock')).toBe(true);
  });
  it('normalizza case/punteggiatura', () => {
    expect(tagsCollide('Hip-Hop', 'hip hop')).toBe(true);
  });
  it('tag troppo corti non collimano in substring (solo esatto)', () => {
    expect(tagsCollide('pop', 'pop')).toBe(true);
    expect(tagsCollide('em', 'emo')).toBe(false);
  });
  it('tag diversi non collimano', () => {
    expect(tagsCollide('jazz', 'metal')).toBe(false);
    expect(tagsCollide('techno', 'bossa nova')).toBe(false);
  });
});

describe('tagOverlap — sovrapposizione di nuvole di tag', () => {
  it('nuvola vuota o sconosciuta = 0 (incertezza neutra)', () => {
    expect(tagOverlap([], ['rock'])).toBe(0);
    expect(tagOverlap(['rock'], [])).toBe(0);
    expect(tagOverlap([], [])).toBe(0);
  });
  it('simmetrica per costruzione', () => {
    const a = ['rock', 'hard rock'];
    const b = ['hard rock', 'grunge'];
    expect(tagOverlap(a, b)).toBe(tagOverlap(b, a));
  });
  it('coppie di soli ombrelli scontate: pop×pop < hard rock×rock', () => {
    expect(UMBRELLA_TAGS.has('pop')).toBe(true);
    const umbrellaPair = tagOverlap(['pop'], ['pop']);
    const specificPair = tagOverlap(['hard rock'], ['rock']);
    expect(umbrellaPair).toBeGreaterThan(0);
    expect(umbrellaPair).toBeLessThan(specificPair);
  });
  it('nuvole dense collimanti valgono più di un singolo match', () => {
    const dense = tagOverlap(['rock', 'hard rock', 'classic rock'], ['rock', 'hard rock']);
    const sparse = tagOverlap(['rock'], ['rock']);
    expect(dense).toBeGreaterThan(sparse);
  });
  it('nessuna collisione = 0', () => {
    expect(tagOverlap(['jazz', 'bebop'], ['metal', 'thrash'])).toBe(0);
  });
});

describe('flowOrder — sequenza coerente della scaletta', () => {
  const tr = (id: string, artist: string): { id: string; artist: string } => ({ id, artist });

  it('senza tag noti restituisce l\'ordine di ingresso (degradazione neutra)', () => {
    const input = [tr('1', 'A'), tr('2', 'B'), tr('3', 'C'), tr('4', 'D'), tr('5', 'E')];
    const out = flowOrder(input, () => [], (x) => x.artist, 4);
    expect(out.map((x) => x.id)).toEqual(['1', '2', '3', '4', '5']);
  });

  it('il primo brano non si sposta mai', () => {
    const tags = new Map([['j1', ['jazz']], ['j2', ['jazz']], ['m1', ['metal']]]);
    const input = [tr('m1', 'A'), tr('j1', 'B'), tr('j2', 'C')];
    const out = flowOrder(input, (x) => tags.get(x.id) ?? [], undefined, 4);
    expect(out[0].id).toBe('m1'); // anche se i jazz si raggrupperebbero volentieri
  });

  it('raggruppa i generi compatibili entro le finestre', () => {
    const tags = new Map([
      ['j1', ['jazz']], ['j2', ['jazz', 'swing']], ['m1', ['metal']], ['m2', ['heavy metal']], ['p1', ['pop']],
    ]);
    const input = [tr('j1', 'A1'), tr('m1', 'A2'), tr('j2', 'A3'), tr('m2', 'A4'), tr('p1', 'A5')];
    const out = flowOrder(input, (x) => tags.get(x.id) ?? [], (x) => x.artist, 4);
    expect(out.map((x) => x.id)).toEqual(['j1', 'j2', 'm1', 'm2', 'p1']);
  });

  it('conserva il multiset esatto (nessun brano perso o duplicato)', () => {
    const tags = new Map([['a', ['rock']], ['b', ['pop']], ['c', ['rock']], ['d', ['jazz']]]);
    const input = [tr('a', 'A'), tr('b', 'B'), tr('c', 'C'), tr('d', 'D'), tr('x1', 'E'), tr('x2', 'F')];
    const out = flowOrder(input, (x) => tags.get(x.id) ?? [], (x) => x.artist, 3);
    expect([...out.map((x) => x.id)].sort()).toEqual([...input.map((x) => x.id)].sort());
  });

  it('deterministica a parità di ingresso', () => {
    const tags = new Map([['a', ['rock']], ['b', ['pop']], ['c', ['rock']], ['d', ['pop']]]);
    const input = [tr('a', 'A'), tr('b', 'B'), tr('c', 'C'), tr('d', 'D')];
    const run = () => flowOrder(input, (x) => tags.get(x.id) ?? [], (x) => x.artist, 4).map((x) => x.id).join();
    expect(run()).toBe(run());
  });

  it('mai due dello stesso artista adiacenti se esiste alternativa nella finestra', () => {
    const input = [tr('a1', 'Same'), tr('a2', 'Same'), tr('b', 'Other'), tr('c', 'Third')];
    const out = flowOrder(input, () => [], (x) => x.artist, 4);
    // a1 apre (fisso); a2 non può seguirlo subito perché b/c sono alternative
    expect(out[1].id).not.toBe('a2');
    expect(out[1].artist).not.toBe('Same');
  });

  it('stesso artista ammesso in coda quando non ci sono alternative', () => {
    const input = [tr('a1', 'Same'), tr('a2', 'Same'), tr('a3', 'Same')];
    const out = flowOrder(input, () => [], (x) => x.artist, 4);
    expect(out).toHaveLength(3); // niente perdite anche in caso patologico
  });

  it('senza artistOf il vincolo artista non si applica', () => {
    const input = [tr('a1', 'Same'), tr('a2', 'Same'), tr('b', 'Other')];
    const out = flowOrder(input, () => [], undefined, 4);
    expect(out.map((x) => x.id)).toEqual(['a1', 'a2', 'b']);
  });

  it('meno di 3 elementi: copia invariata', () => {
    const input = [tr('a', 'A'), tr('b', 'B')];
    expect(flowOrder(input, () => ['rock'], (x) => x.artist).map((x) => x.id)).toEqual(['a', 'b']);
  });

  it('non sposta oltre la finestra: il n.2 non finisce in fondo', () => {
    // 8 elementi, tag solo su alcuni: il secondo resta nel primo blocco
    const tags = new Map([['t7', ['rock']], ['t8', ['rock']]]);
    const input = Array.from({ length: 8 }, (_, i) => tr(`t${i}`, `A${i}`));
    const out = flowOrder(input, (x) => tags.get(x.id) ?? [], (x) => x.artist, 4);
    expect(out.slice(0, 5).map((x) => x.id)).toContain('t1');
  });
});

describe('themeAnchorDelta — ancora anti-deriva delle continuazioni', () => {
  it('un tag collimante premia sempre (+0.9)', () => {
    expect(themeAnchorDelta(1, true, true)).toBe(0.9);
    expect(themeAnchorDelta(2, true, false)).toBe(0.9);
  });
  it('strict: artista classificato fuori tema affonda (−0.9)', () => {
    expect(themeAnchorDelta(0, true, true)).toBe(-0.9);
  });
  it('strict: non classificato paga solo l\'incertezza (−0.15), non un veto', () => {
    expect(themeAnchorDelta(0, false, true)).toBe(-0.15);
    expect(themeAnchorDelta(0, false, true)).toBeGreaterThan(themeAnchorDelta(0, true, true));
  });
  it('lenient (mood/personali): comportamento storico −0.35', () => {
    expect(themeAnchorDelta(0, true, false)).toBe(-0.35);
    expect(themeAnchorDelta(0, false, false)).toBe(-0.35);
  });
  it('in tema batte sempre fuori tema, in entrambi i regimi', () => {
    for (const strict of [true, false]) {
      expect(themeAnchorDelta(1, true, strict)).toBeGreaterThan(themeAnchorDelta(0, true, strict));
    }
  });
});

describe('scoring scalette — contratto dei nuovi termini (specchio recommend.ts)', () => {
  // Rank normalizzato /50 clampato: la seconda query YT (rank 30..49) non
  // finisce più sottozero come con /30 — era un affossamento sistematico dei
  // brani dalla formulazione 'music', spesso i più a tema del pool.
  const rankScore = (rank: number | undefined) => (rank != null ? 1 - Math.min(1, rank / 50) : 0);
  it('rank: la seconda query non è penalizzata sottozero', () => {
    expect(rankScore(0)).toBeCloseTo(1, 5);
    expect(rankScore(30)).toBeCloseTo(0.4, 5);  // primo della 2ª query ~ coda della 1ª
    expect(rankScore(49)).toBeGreaterThan(0);   // mai negativo
    expect(rankScore(29)).toBeCloseTo(rankScore(30), 1); // continuità tra le due query
  });
  // Accordo multi-fonte: proposto da più grafi indipendenti = corroborato.
  const agreement = (n: number) => Math.min(1, (n - 1) / 2);
  it('agreement: monotona, zero a fonte singola, piena a 3+', () => {
    expect(agreement(1)).toBe(0);
    expect(agreement(2)).toBeCloseTo(0.5, 5);
    expect(agreement(3)).toBe(1);
    expect(agreement(5)).toBe(1); // clampata
  });
});
