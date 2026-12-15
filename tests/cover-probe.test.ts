import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveLargeArt, cachedLargeArt, clearArtCache } from '../src/renderer/src/coverProbe';

// Image finto controllabile: probeImage lo istanzia e gli assegna src —
// qui decidiamo noi quando e come "carica" (dimensioni naturali simulate).
type ImgHandler = () => void;
class FakeImage {
  static instances: FakeImage[] = [];
  static nextDims: { w: number; h: number } | null = { w: 1280, h: 720 };
  static fail = false;
  onload: ImgHandler | null = null;
  onerror: ImgHandler | null = null;
  naturalWidth = 0;
  naturalHeight = 0;
  private _src = '';
  constructor() { FakeImage.instances.push(this); }
  set src(v: string) {
    this._src = v;
    if (!v) return;
    queueMicrotask(() => {
      if (FakeImage.fail) { this.onerror?.(); return; }
      const d = FakeImage.nextDims;
      if (!d) { this.onerror?.(); return; }
      this.naturalWidth = d.w; this.naturalHeight = d.h;
      this.onload?.();
    });
  }
  get src() { return this._src; }
}

beforeEach(() => {
  clearArtCache();
  FakeImage.instances = [];
  FakeImage.nextDims = { w: 1280, h: 720 };
  FakeImage.fail = false;
  vi.stubGlobal('Image', FakeImage);
});
afterEach(() => { vi.unstubAllGlobals(); });

const MQ = 'https://i.ytimg.com/vi/abc123/mqdefault.jpg';
const MAXRES = 'https://i.ytimg.com/vi/abc123/maxresdefault.jpg';

describe('resolveLargeArt', () => {
  it('maxres reale (1280×720): restituisce l URL hi-res', async () => {
    expect(await resolveLargeArt(MQ, 'abc123')).toBe(MAXRES);
  });
  it('placeholder 120×90: ricade sulla thumbnail base', async () => {
    FakeImage.nextDims = { w: 120, h: 90 };
    expect(await resolveLargeArt(MQ, 'abc123')).toBe(MQ);
  });
  it('maxres irraggiungibile: ricade sulla thumbnail base', async () => {
    FakeImage.fail = true;
    expect(await resolveLargeArt(MQ, 'abc123')).toBe(MQ);
  });
  it('googleusercontent: escalation a w1080 se la sonda carica', async () => {
    const gs = 'https://lh3.googleusercontent.com/x=w120-h120-l90-rj';
    const r = await resolveLargeArt(gs, undefined);
    expect(r).toBe('https://lh3.googleusercontent.com/x=w1080-h1080-l90-rj');
  });
  it('cache per videoId: la seconda risoluzione NON ri-sonda la rete', async () => {
    await resolveLargeArt(MQ, 'abc123');
    const probes = FakeImage.instances.length;
    expect(probes).toBe(1);
    expect(await resolveLargeArt(MQ, 'abc123')).toBe(MAXRES);
    expect(FakeImage.instances.length).toBe(probes); // zero nuove sonde
    expect(cachedLargeArt(MQ, 'abc123')).toBe(MAXRES);
  });
  it('cache negativa: anche il placeholder non viene ri-sondato', async () => {
    FakeImage.nextDims = { w: 120, h: 90 };
    await resolveLargeArt(MQ, 'abc123');
    const probes = FakeImage.instances.length;
    await resolveLargeArt(MQ, 'abc123');
    expect(FakeImage.instances.length).toBe(probes);
  });
  it('sonde parallele deduplicate: una sola Image per videoId', async () => {
    const [a, b] = await Promise.all([resolveLargeArt(MQ, 'abc123'), resolveLargeArt(MQ, 'abc123')]);
    expect(a).toBe(MAXRES);
    expect(b).toBe(MAXRES);
    expect(FakeImage.instances.length).toBe(1);
  });
  it('data:/blob:/media: e path locali passano invariati senza sonda', async () => {
    expect(await resolveLargeArt('data:image/jpeg;base64,xx', 'abc123')).toBe('data:image/jpeg;base64,xx');
    expect(await resolveLargeArt('/media/cover/3', 'abc123')).toBe('/media/cover/3');
    expect(FakeImage.instances.length).toBe(0);
  });
  it('src undefined → undefined, nessuna sonda', async () => {
    expect(await resolveLargeArt(undefined, 'abc123')).toBeUndefined();
    expect(FakeImage.instances.length).toBe(0);
  });
  it('cachedLargeArt è undefined prima della prima sonda (sync, niente attesa)', () => {
    expect(cachedLargeArt(MQ, 'abc123')).toBeUndefined();
  });
});
