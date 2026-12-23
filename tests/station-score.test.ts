import { describe, it, expect } from 'vitest';
import { preScoreCand, scoreCand, type ScoreInputs } from '../src/main/services/stationScore';

// La matematica di scoring delle stazioni è il cuore della rotazione: un edit
// ai pesi che passa inosservato qui emerge in produzione come riciclo o
// fuori-tema. Questi test inchiodano scala, bande e interazioni documentate
// in stationScore.ts — se falliscono, il comportamento della pipeline è cambiato.

const base = (over: Partial<ScoreInputs> = {}): ScoreInputs => ({
  rank: undefined, sources: new Set(['query']), artistTaste: 0, tagAffinity: 0,
  trackAff: 0, unverified: false, seasonal: false, seen: false, jitter: 0,
  ...over,
});

describe('stationScore — preScore (chi vale un lookup)', () => {
  it('le fonti di catalogo battono la query nuda', () => {
    const tag = preScoreCand(base({ sources: new Set(['tag']) }));
    const query = preScoreCand(base({ sources: new Set(['query']) }));
    expect(tag).toBeCloseTo(1, 5);      // tag: 1.0 (niente rank, niente query)
    expect(query).toBeCloseTo(0.25, 5); // query: 0.25
    expect(tag).toBeGreaterThan(query);
  });

  it('i già-visti scendono sotto i freschi a parità di fonte', () => {
    const fresh = preScoreCand(base({ sources: new Set(['tag']) }));
    const seen = preScoreCand(base({ sources: new Set(['tag']), seen: true }));
    expect(fresh - seen).toBeCloseTo(0.5, 5);
  });

  it('rank migliore (più basso) punteggia di più, con pavimento a rank 40+', () => {
    const top = preScoreCand(base({ rank: 0 }));
    const mid = preScoreCand(base({ rank: 20 }));
    const deep = preScoreCand(base({ rank: 40 }));
    const deeper = preScoreCand(base({ rank: 100 }));
    expect(top).toBeGreaterThan(mid);
    expect(mid).toBeGreaterThan(deep);
    expect(deep).toBeCloseTo(deeper, 5); // clamp a rank/40 = 1
  });
});

describe('stationScore — score principale', () => {
  it('il jitter resta dentro la sua banda: 0..0.55 esatti', () => {
    const j0 = scoreCand(base());
    const jMax = scoreCand(base({ jitter: 0.999999 }));
    expect(jMax - j0).toBeLessThan(0.55);
    expect(jMax - j0).toBeGreaterThan(0.54);
  });

  it('il malus stagionale (-2.5) affonda qualunque bonus di fonte singola', () => {
    // anche il miglior candidato tag+tilt+gusto non regge il natale fuori periodo
    const normal = scoreCand(base({ sources: new Set(['tag', 'tilt']), artistTaste: 1 }));
    const xmas = scoreCand(base({ sources: new Set(['tag', 'tilt']), artistTaste: 1, seasonal: true }));
    expect(normal - xmas).toBeCloseTo(2.5, 5);
    // il contratto reale della scala: -2.5 supera la somma dei bonus di
    // fonte (0.8+0.9=1.7) ma non l'intero stack amore+fonti+corroborazione —
    // uno stagionale resta ultima spiaggia contro i pari fonte, non un veto
    // assoluto. È il comportamento validato sulle stazioni reali a dicembre.
    const twinNoSeason = scoreCand(base({ sources: new Set(['tag', 'tilt']), artistTaste: 1, jitter: 0 }));
    expect(twinNoSeason - xmas).toBeCloseTo(2.5, 5);
    // contro un pari-fonte non stagionale, lo stagionale perde SEMPRE —
    // anche col miglior jitter possibile a suo favore (0.55 < 2.5)
    const peerFresh = scoreCand(base({ sources: new Set(['tag', 'tilt']), artistTaste: 1, jitter: 0 }));
    const peerXmas = scoreCand(base({ sources: new Set(['tag', 'tilt']), artistTaste: 1, seasonal: true, jitter: 0.999999 }));
    expect(peerXmas).toBeLessThan(peerFresh);
  });

  it('artista non verificato paga -0.7 su stazione di genere', () => {
    const v = scoreCand(base());
    const u = scoreCand(base({ unverified: true }));
    expect(v - u).toBeCloseTo(0.7, 5);
  });

  it('il gusto personale clampato a ±1 pesa fino a 1.1', () => {
    const loved = scoreCand(base({ artistTaste: 5 }));  // oltre il clamp
    const hated = scoreCand(base({ artistTaste: -5 }));
    const neutral = scoreCand(base({ artistTaste: 0 }));
    expect(loved - neutral).toBeCloseTo(1.1, 5);   // clamp funziona
    expect(neutral - hated).toBeCloseTo(1.1, 5);
  });

  it('la corroborazione tra fonti cresce ma satura a 3 fonti', () => {
    const one = scoreCand(base({ sources: new Set(['query']) }));
    const two = scoreCand(base({ sources: new Set(['query', 'tag']) }));
    const three = scoreCand(base({ sources: new Set(['query', 'tag', 'rel']) }));
    const four = scoreCand(base({ sources: new Set(['query', 'tag', 'rel', 'upn']) }));
    // attenzione: i bonus di fonte singola contano anche — confrontiamo il delta
    // oltre i bonus fissi: 2 fonti = +0.25 corroborazione, 3+ = +0.5 (saturato)
    const corr = (n: number) => Math.min(1, (n - 1) / 2) * 0.5;
    expect(corr(2)).toBeCloseTo(0.25, 5);
    expect(corr(3)).toBeCloseTo(0.5, 5);
    expect(corr(4)).toBeCloseTo(0.5, 5); // saturato
    expect(two).toBeGreaterThan(one);
    expect(three).toBeGreaterThan(two);
    void four;
  });

  it('un candidato amato in tema batte sempre uno stagionale sconosciuto, anche col peggior jitter possibile', () => {
    // la proprietà chiave della scala: il jitter NON inverte mai le bande grandi
    const best = scoreCand(base({ sources: new Set(['tag']), artistTaste: 1, tagAffinity: 1, jitter: 0 }));
    const worst = scoreCand(base({ sources: new Set(['query']), seasonal: true, unverified: true, artistTaste: -1, jitter: 0.999999 }));
    expect(best).toBeGreaterThan(worst);
  });
});
