import { describe, expect, it, vi } from 'vitest';
import { jpegSize, coverCandidates, fetchBestCover } from '../src/main/services/coverFetch';

// JPEG minimo costruito a mano: SOI + SOF0 con le dimensioni richieste.
// Basta al parser: non serve un'immagine decodificabile.
function fakeJpeg(width: number, height: number): Buffer {
  const buf = Buffer.alloc(2 + 2 + 2 + 5 + 4);
  buf[0] = 0xff; buf[1] = 0xd8;                    // SOI
  buf[2] = 0xff; buf[3] = 0xc0;                    // SOF0
  buf.writeUInt16BE(7 + 4, 4);                     // lunghezza segmento
  buf[6] = 8;                                      // precisione
  buf.writeUInt16BE(height, 7);
  buf.writeUInt16BE(width, 9);
  return buf;
}
// JPEG con un segmento APP0 prima del SOF (layout reale dei file JFIF).
function fakeJpegWithApp0(width: number, height: number): Buffer {
  const app0len = 16;
  const buf = Buffer.alloc(2 + 2 + 2 + app0len + 2 + 2 + 5 + 4);
  buf[0] = 0xff; buf[1] = 0xd8;
  buf[2] = 0xff; buf[3] = 0xe0;                    // APP0
  buf.writeUInt16BE(app0len, 4);
  const sof = 2 + 2 + 2 + app0len;
  buf[sof] = 0xff; buf[sof + 1] = 0xc0;
  buf.writeUInt16BE(7 + 4, sof + 2);
  buf[sof + 4] = 8;
  buf.writeUInt16BE(height, sof + 5);
  buf.writeUInt16BE(width, sof + 7);
  return buf;
}

describe('jpegSize', () => {
  it('legge le dimensioni dal SOF0', () => {
    expect(jpegSize(fakeJpeg(1280, 720))).toEqual({ width: 1280, height: 720 });
  });
  it('salta i segmenti APP0 prima del SOF (layout JFIF reale)', () => {
    expect(jpegSize(fakeJpegWithApp0(320, 180))).toEqual({ width: 320, height: 180 });
  });
  it('rifiuta non-JPEG e troncamenti', () => {
    expect(jpegSize(Buffer.from('not a jpeg at all'))).toBeNull();
    expect(jpegSize(Buffer.alloc(3))).toBeNull();
    expect(jpegSize(Buffer.from([0xff, 0xd8]))).toBeNull();
  });
});

const MQ = 'https://i.ytimg.com/vi/abc123/mqdefault.jpg';

describe('coverCandidates', () => {
  it('ytimg: maxres prima, poi src, poi mq di sicurezza', () => {
    expect(coverCandidates(MQ)).toEqual([
      'https://i.ytimg.com/vi/abc123/maxresdefault.jpg',
      MQ,
    ]);
  });
  it('googleusercontent: w1080 prima della src', () => {
    const gs = 'https://lh3.googleusercontent.com/x=w120-h120-l90-rj';
    const c = coverCandidates(gs);
    expect(c[0]).toBe('https://lh3.googleusercontent.com/x=w1080-h1080-l90-rj');
    expect(c[1]).toBe(gs);
  });
  it('sorgente ignota + videoId yt: ricostruisce maxres dal videoId', () => {
    const c = coverCandidates(undefined, 'abc123');
    expect(c[0]).toBe('https://i.ytimg.com/vi/abc123/maxresdefault.jpg');
  });
  it('audius: nessuna escalation ytimg', () => {
    const c = coverCandidates('https://audius.co/img.jpg', 'audius:9');
    expect(c).toEqual(['https://audius.co/img.jpg']);
  });
});

function mockFetchWith(map: Record<string, Buffer | 'err' | 'http500'>): typeof fetch {
  return vi.fn(async (url: unknown) => {
    const v = map[String(url)];
    if (v === undefined || v === 'err') throw new Error('network down');
    if (v === 'http500') return { ok: false, status: 500, arrayBuffer: async () => new ArrayBuffer(0) } as Response;
    return { ok: true, status: 200, arrayBuffer: async () => v.buffer.slice(v.byteOffset, v.byteOffset + v.length) } as unknown as Response;
  }) as unknown as typeof fetch;
}

describe('fetchBestCover', () => {
  it('preferisce il maxres 1280×720 quando è un JPEG reale', async () => {
    const big = fakeJpegWithApp0(1280, 720);
    const f = mockFetchWith({ 'https://i.ytimg.com/vi/abc123/maxresdefault.jpg': big });
    const r = await fetchBestCover(MQ, undefined, f);
    expect(r?.width).toBe(1280);
    expect(r?.data.equals(big)).toBe(true);
  });
  it('scarta il placeholder grigio 120×90 (200 OK ma maxres mancante) e ricade su mq', async () => {
    const f = mockFetchWith({
      'https://i.ytimg.com/vi/abc123/maxresdefault.jpg': fakeJpeg(120, 90), // placeholder!
      [MQ]: fakeJpegWithApp0(320, 180),
    });
    const r = await fetchBestCover(MQ, undefined, f);
    expect(r?.width).toBe(320);
  });
  it('ricade al candidato successivo su errore di rete o HTTP non-ok', async () => {
    const f = mockFetchWith({
      'https://i.ytimg.com/vi/abc123/maxresdefault.jpg': 'err',
      [MQ]: fakeJpegWithApp0(320, 180),
    });
    const r = await fetchBestCover(MQ, undefined, f);
    expect(r?.width).toBe(320);
  });
  it('scarta payload non-JPEG (es. webp mascherato) e prosegue la catena', async () => {
    const f = mockFetchWith({
      'https://i.ytimg.com/vi/abc123/maxresdefault.jpg': Buffer.from('RIFF....WEBP'),
      [MQ]: fakeJpegWithApp0(320, 180),
    });
    const r = await fetchBestCover(MQ, undefined, f);
    expect(r?.width).toBe(320);
  });
  it('undefined se nessun candidato è valido — l embed è opzionale', async () => {
    const f = mockFetchWith({});
    expect(await fetchBestCover(MQ, undefined, f)).toBeUndefined();
  });
});

describe('Fase 1.3 — allowlist host, cap, redirect rivalidati', () => {
  it('host LAN/estranei mai fetchati (SSRF)', async () => {
    const fetchImpl = vi.fn(async () => { throw new Error('non deve essere chiamato'); }) as unknown as typeof fetch;
    expect(await fetchBestCover('https://192.168.1.1/admin.jpg', undefined, fetchImpl)).toBeUndefined();
    expect(await fetchBestCover('https://evil.example/x.jpg', undefined, fetchImpl)).toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('redirect verso host non ammesso rifiutato', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false, status: 302,
      headers: { get: (k: string) => (k === 'location' ? 'https://192.168.1.1/x.jpg' : null) },
      arrayBuffer: async () => new ArrayBuffer(0),
    })) as unknown as typeof fetch;
    expect(await fetchBestCover('https://i.ytimg.com/vi/abc123/mqdefault.jpg', undefined, fetchImpl)).toBeUndefined();
  });
  it('risposta oltre il cap scartata senza bufferizzare tutto', async () => {
    const big = Buffer.alloc(2_000_001);
    fakeJpeg(1280, 720).copy(big);
    const fetchImpl = vi.fn(async () => ({
      ok: true, status: 200,
      headers: { get: () => String(big.length) },
      arrayBuffer: async () => big.buffer.slice(big.byteOffset, big.byteOffset + big.length),
    })) as unknown as typeof fetch;
    expect(await fetchBestCover('https://i.ytimg.com/vi/abc123/maxresdefault.jpg', undefined, fetchImpl)).toBeUndefined();
  });
});
