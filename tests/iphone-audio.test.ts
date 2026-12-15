import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { rankAudioFormats } from '../src/renderer/src/direct';
import { audioMimeForPath, AUDIO_MIME } from '../src/main/mediaMime';

// Dipendenze browser-only dei moduli renderer: mockate, la logica testata è pura.
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => false, getPlatform: () => 'web' },
  CapacitorHttp: { request: vi.fn() },
  registerPlugin: () => null,
}));
vi.mock('../src/renderer/src/api', () => ({ isRemote: () => false }));
vi.mock('../src/renderer/src/remote', () => ({
  remoteBase: () => '',
  remoteToken: () => '',
  isOnline: () => true,
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('rankAudioFormats', () => {
  const aacLow = { has_audio: true, has_video: false, mime_type: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 128, tag: 'aac128' };
  const aacHigh = { has_audio: true, has_video: false, mime_type: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 256, tag: 'aac256' };
  const opus = { has_audio: true, has_video: false, mime_type: 'audio/webm; codecs="opus"', bitrate: 160, tag: 'opus' };
  const ec3 = { has_audio: true, has_video: false, mime_type: 'audio/mp4; codecs="ec-3"', bitrate: 640, tag: 'ec3' };
  const video = { has_audio: true, has_video: true, mime_type: 'video/mp4', bitrate: 800, tag: 'av' };

  it('tiene solo i formati audio-only', () => {
    const out = rankAudioFormats([video, aacLow]);
    expect(out.map((f) => f.tag)).toEqual(['aac128']);
  });

  it('mp4a vince su opus anche a bitrate inferiore; a parità di tier vince il bitrate', () => {
    const out = rankAudioFormats([opus, aacLow, aacHigh]);
    expect(out.map((f) => f.tag)).toEqual(['aac256', 'aac128', 'opus']);
  });

  it('mp4a vince su ec-3 anche se ec-3 ha bitrate molto più alto', () => {
    const out = rankAudioFormats([ec3, aacLow]);
    expect(out.map((f) => f.tag)).toEqual(['aac128', 'ec3']);
  });

  it('iOS: canPlayType vuoto per webm filtra opus dalla lista', () => {
    const canPlay = (mime: string) => (mime.includes('webm') ? '' : 'probably');
    const out = rankAudioFormats([opus, aacLow], canPlay);
    expect(out.map((f) => f.tag)).toEqual(['aac128']);
  });

  it('se canPlayType rifiuta TUTTO si tiene la lista intera (ambiente sintetico)', () => {
    const out = rankAudioFormats([opus, aacLow], () => '');
    expect(out).toHaveLength(2);
  });

  it('formati senza mime_type non vengono filtrati dal canPlay', () => {
    const noMime = { has_audio: true, has_video: false, bitrate: 100, tag: 'nomime' };
    const out = rankAudioFormats([noMime], () => '');
    expect(out).toHaveLength(1);
  });
});

describe('equalizer: eqResume / eqDisarm', () => {
  class FakeAudioContext {
    state = 'suspended';
    resumeCalls = 0;
    destination = {};
    constructor() { FakeAudioContext.instances.push(this); }
    static instances: FakeAudioContext[] = [];
    resume(): Promise<void> { this.resumeCalls += 1; this.state = 'running'; return Promise.resolve(); }
    createMediaElementSource(): unknown { return { connect: (x: unknown) => x }; }
    createBiquadFilter(): unknown {
      return { type: '', frequency: { value: 0 }, Q: { value: 0 }, gain: { value: 0 }, connect: (x: unknown) => x };
    }
  }

  async function freshEq() {
    vi.resetModules();
    FakeAudioContext.instances = [];
    vi.stubGlobal('window', { AudioContext: FakeAudioContext });
    vi.stubGlobal('location', { origin: 'http://localhost:48484' });
    return import('../src/renderer/src/equalizer');
  }

  it('eqResume non esplode senza AudioContext e riprende un ctx suspended/interrupted', async () => {
    const eq = await freshEq();
    expect(() => eq.eqResume()).not.toThrow(); // nessun ctx: no-op

    const el = {} as HTMLAudioElement;
    eq.eqAttach(el); // crea il ctx (parte suspended, come iOS in useEffect)
    const ctx = FakeAudioContext.instances[0];
    expect(ctx).toBeTruthy();
    ctx.state = 'interrupted'; // lockscreen/chiamata iOS
    const before = ctx.resumeCalls;
    eq.eqResume();
    expect(ctx.resumeCalls).toBe(before + 1);
  });

  it('eqDisarm spegne armed solo senza catene: eqSrc smette di wrappare', async () => {
    const eq = await freshEq();
    eq.eqArm();
    const wrapped = await eq.eqSrc('http://ext.example.com/stream.mp3');
    expect(wrapped.startsWith('media://gs/')).toBe(true); // armato: wrap attivo

    eq.eqDisarm(); // nessuna catena attaccata → disarma
    const plain = await eq.eqSrc('http://ext.example.com/stream.mp3');
    expect(plain).toBe('http://ext.example.com/stream.mp3');
  });

  it('eqDisarm NON disarma se esiste almeno una catena attaccata', async () => {
    const eq = await freshEq();
    eq.eqArm();
    eq.eqAttach({} as HTMLAudioElement);
    eq.eqDisarm();
    const wrapped = await eq.eqSrc('http://ext.example.com/stream.mp3');
    expect(wrapped.startsWith('media://gs/')).toBe(true);
  });
});

describe('audioMimeForPath (remote.ts serveMedia)', () => {
  it('mappa le estensioni ai MIME corretti per iOS/nosniff', () => {
    expect(audioMimeForPath('/musica/brano.mp3')).toBe('audio/mpeg');
    expect(audioMimeForPath('/musica/brano.m4a')).toBe('audio/mp4');
    expect(audioMimeForPath('/musica/brano.mp4')).toBe('audio/mp4');
    expect(audioMimeForPath('/musica/brano.aac')).toBe('audio/aac');
    expect(audioMimeForPath('/musica/brano.wav')).toBe('audio/wav');
    expect(audioMimeForPath('/musica/brano.flac')).toBe('audio/flac');
    expect(audioMimeForPath('/musica/brano.ogg')).toBe('audio/ogg');
    expect(audioMimeForPath('/musica/brano.opus')).toBe('audio/ogg');
    expect(audioMimeForPath('/musica/brano.webm')).toBe('audio/webm');
    expect(audioMimeForPath('/musica/brano.M4A')).toBe('audio/mp4'); // case-insensitive
    expect(audioMimeForPath('/musica/brano.xyz')).toBe('audio/mpeg'); // fallback
  });

  it('la mappa non ha chiavi con maiuscole né senza punto', () => {
    for (const k of Object.keys(AUDIO_MIME)) expect(k).toMatch(/^\.[a-z0-9]+$/);
  });
});

describe('sw.js servePhoneAudio', () => {
  const sw = readFileSync(fileURLToPath(new URL('../src/renderer/public/sw.js', import.meta.url)), 'utf-8');

  it('sniffa il MIME dai magic bytes quando il blob è octet-stream', () => {
    expect(sw).toContain('sniffAudioMime');
    expect(sw).toContain('application/octet-stream');
    // signature: ID3/frame-sync mp3, ftyp, OggS, fLaC, RIFF, EBML webm
    expect(sw).toContain('0x49');
    expect(sw).toContain('0x44'); // ID3
    expect(sw).toContain('0x66');
    expect(sw).toContain('0x74');
    expect(sw).toContain('0x79');
    expect(sw).toContain('0x70'); // ftyp
    expect(sw).toContain("'audio/mp4'");
    expect(sw).toContain("'audio/ogg'");
    expect(sw).toContain("'audio/flac'");
    expect(sw).toContain("'audio/wav'");
    expect(sw).toContain("'audio/webm'");
  });

  it('gestisce HEAD con corpo nullo e stessi header', () => {
    expect(sw).toContain("req.method === 'HEAD'");
    expect(sw).toContain('head ? null : part');
    expect(sw).toContain('head ? null : blob');
  });
});
