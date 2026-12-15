import { describe, expect, it } from 'vitest';
import { buildChain, ytVidOf, gsThumbAt, isGsThumb, YT_PLACEHOLDER_W, YT_PLACEHOLDER_H } from '../src/renderer/src/coverChain';

const MQ = 'https://i.ytimg.com/vi/abc123xyz00/mqdefault.jpg';
const GS = 'https://lh3.googleusercontent.com/abcdef=w120-h120-l90-rj';

describe('ytVidOf', () => {
  it('estrae il videoId dagli URL ytimg (anche webp)', () => {
    expect(ytVidOf(MQ)).toBe('abc123xyz00');
    expect(ytVidOf('https://i.ytimg.com/vi_webp/qqq111/hqdefault.webp')).toBe('qqq111');
  });
  it('usa il videoId passato come fallback, mai per sorgenti non-yt (audius)', () => {
    expect(ytVidOf(undefined, 'vid999')).toBe('vid999');
    expect(ytVidOf('https://audius.co/x.jpg', 'audius:123')).toBeUndefined();
  });
});

describe('isGsThumb / gsThumbAt', () => {
  it('riconosce e riscrive il parametro dimensionale googleusercontent', () => {
    expect(isGsThumb(GS)).toBe(true);
    expect(isGsThumb(MQ)).toBe(false);
    expect(gsThumbAt(GS, 1080)).toBe('https://lh3.googleusercontent.com/abcdef=w1080-h1080-l90-rj');
  });
});

describe('buildChain small (liste)', () => {
  it('NON escala a maxres: mq prima, file piccoli per le liste', () => {
    const chain = buildChain(MQ, undefined);
    expect(chain[0]).toBe(MQ);
    expect(chain).not.toContain('https://i.ytimg.com/vi/abc123xyz00/maxresdefault.jpg');
  });
  it('catena ytimg: src, poi mq → hq → default senza duplicati', () => {
    const chain = buildChain(MQ, undefined);
    expect(chain).toEqual([
      MQ,
      'https://i.ytimg.com/vi/abc123xyz00/hqdefault.jpg',
      'https://i.ytimg.com/vi/abc123xyz00/default.jpg',
    ]);
  });
  it('mq prima di hq: 16:9 pulito senza bande nere 4:3', () => {
    const chain = buildChain('https://i.ytimg.com/vi/abc123xyz00/maxresdefault.jpg', undefined);
    const mq = chain.indexOf('https://i.ytimg.com/vi/abc123xyz00/mqdefault.jpg');
    const hq = chain.indexOf('https://i.ytimg.com/vi/abc123xyz00/hqdefault.jpg');
    expect(mq).toBeGreaterThan(-1);
    expect(mq).toBeLessThan(hq);
  });
});

describe('buildChain large (NowPlaying/poster/lockscreen)', () => {
  it('escala a maxresdefault prima della src per ytimg', () => {
    const chain = buildChain(MQ, undefined, { large: true });
    expect(chain[0]).toBe('https://i.ytimg.com/vi/abc123xyz00/maxresdefault.jpg');
    expect(chain[1]).toBe(MQ);
  });
  it('escala a w1080 per googleusercontent conservando la src come fallback', () => {
    const chain = buildChain(GS, undefined, { large: true });
    expect(chain[0]).toBe('https://lh3.googleusercontent.com/abcdef=w1080-h1080-l90-rj');
    expect(chain[1]).toBe(GS);
    expect(chain).toHaveLength(2);
  });
  it('src già maxres: nessun duplicato in testa', () => {
    const hi = 'https://i.ytimg.com/vi/abc123xyz00/maxresdefault.jpg';
    const chain = buildChain(hi, undefined, { large: true });
    expect(chain.filter((u) => u === hi)).toHaveLength(1);
  });
  it('ricostruisce la catena dal solo videoId quando src non è ytimg (es. /media/cover morto)', () => {
    const chain = buildChain('/media/cover/42', 'abc123xyz00', { large: true });
    expect(chain[0]).toBe('https://i.ytimg.com/vi/abc123xyz00/maxresdefault.jpg');
    expect(chain).toContain('/media/cover/42'); // resta come fallback immediato
  });
  it('src /media/cover SENZA large: nessuna escalation, la copertina locale resta prima (liste veloci)', () => {
    const chain = buildChain('/media/cover/42', 'abc123xyz00');
    expect(chain[0]).toBe('/media/cover/42');
    expect(chain).not.toContain('https://i.ytimg.com/vi/abc123xyz00/maxresdefault.jpg');
  });
  it('videoId con prefisso sorgente (local:/audius:) MAI escalato: l arte importata dell utente vince', () => {
    const chain = buildChain('media://cover/7', 'local:abcdef', { large: true });
    expect(chain).toEqual(['media://cover/7']);
  });
});

describe('buildChain — priorità assolute', () => {
  it('la cover del telefono viene sempre prima di tutto (offline, PC spento)', () => {
    const chain = buildChain(MQ, undefined, { large: true, phoneCover: 'blob:phone-cover' });
    expect(chain[0]).toBe('blob:phone-cover');
    expect(chain[1]).toBe('https://i.ytimg.com/vi/abc123xyz00/maxresdefault.jpg');
  });
  it('sorgenti non-yt senza videoId: solo la src com\'è', () => {
    expect(buildChain('https://audius.co/img.jpg', undefined)).toEqual(['https://audius.co/img.jpg']);
  });
  it('niente src né videoId: catena vuota (icona di ripiego)', () => {
    expect(buildChain(undefined, undefined)).toEqual([]);
  });
});

describe('costanti placeholder', () => {
  it('il placeholder YouTube delle qualità mancanti è il grigio 120×90', () => {
    expect(YT_PLACEHOLDER_W).toBe(120);
    expect(YT_PLACEHOLDER_H).toBe(90);
  });
});
