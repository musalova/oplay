import { describe, it, expect } from 'vitest';
import { IPC } from '../src/shared/types';
import {
  REMOTE_CHANNEL_LEVELS, DESKTOP_ONLY_CHANNELS, canRemoteCall, remoteChannelLevel,
  corsOriginAllowed, pairRequestAllowed,
} from '../src/main/remoteGuards';
import { validateSettingsPatch, sanitizeTrackRef, validateChannelArgs } from '../src/main/validate';

// Matrice canali × livelli (Fase 1.1/1.8): ogni canale IPC è classificato
// allowlist o desktop-only — un nuovo canale non nasce esposto per sbaglio.
describe('allowlist canali remoti', () => {
  it('ogni canale IPC è classificato (allowlist o desktop-only), nessuno in entrambi', () => {
    for (const c of Object.values(IPC)) {
      const inAllow = c in REMOTE_CHANNEL_LEVELS;
      const inDesktop = DESKTOP_ONLY_CHANNELS.has(c);
      expect(inAllow !== inDesktop, `canale ${c}`).toBe(true);
    }
  });

  it('azioni fisiche/globali sono admin, non device', () => {
    for (const c of [IPC.burnStart, IPC.burnErase, IPC.burnEject, IPC.libraryRemove,
      IPC.libraryRestore, IPC.downloadRetry, IPC.downloadDismiss, IPC.downloadClear,
      IPC.playlistExport, IPC.backupExport, IPC.appUpdateCheck, IPC.usersCreate,
      IPC.issuesClear, IPC.remoteInfo, IPC.pairingOpen, IPC.pairingCode]) {
      expect(remoteChannelLevel(c), c).toBe('admin');
      expect(canRemoteCall(c, { admin: false, bound: true }), c).toBe(false);
      expect(canRemoteCall(c, { admin: true, bound: false }), c).toBe(true);
    }
  });

  it('bootstrap solo gate profilo; device richiede binding; ignoto = deny', () => {
    expect(canRemoteCall(IPC.usersList, { admin: false, bound: false })).toBe(true);
    expect(canRemoteCall(IPC.deviceClaim, { admin: false, bound: false })).toBe(true);
    expect(canRemoteCall(IPC.libraryList, { admin: false, bound: false })).toBe(false);
    expect(canRemoteCall(IPC.libraryList, { admin: false, bound: true })).toBe(true);
    expect(canRemoteCall('canale:inventato', { admin: true, bound: true })).toBe(false);
    expect(canRemoteCall(IPC.downloadResolveReply, { admin: true, bound: true })).toBe(false);
    expect(canRemoteCall(IPC.libraryImport, { admin: true, bound: true })).toBe(false);
    expect(canRemoteCall(IPC.appUpdateInstall, { admin: true, bound: true })).toBe(false);
  });
});

describe('CORS e pairing (Fase 1.4)', () => {
  it('origini ammesse: same-origin e localhost WebView; estranee no', () => {
    expect(corsOriginAllowed('http://192.168.1.10:48484', '192.168.1.10:48484')).toBe(true);
    expect(corsOriginAllowed('http://localhost', '192.168.1.10:48484')).toBe(true);
    expect(corsOriginAllowed('http://evil.example', '192.168.1.10:48484')).toBe(false);
    expect(corsOriginAllowed(undefined, 'x')).toBe(true);
  });
  it('/pair richiede header custom e origine ammessa', () => {
    expect(pairRequestAllowed({}, 'h:1')).toBe(false);
    expect(pairRequestAllowed({ 'x-mh-pair': '1' }, 'h:1')).toBe(true);
    expect(pairRequestAllowed({ 'x-mh-pair': '1', origin: 'http://evil.example' }, 'h:1')).toBe(false);
    expect(pairRequestAllowed({ 'x-mh-pair': '1', origin: 'http://localhost' }, 'h:1')).toBe(true);
  });
});

describe('validazione settings (Fase 1.2)', () => {
  it('valori avvelenati scartati, validi tenuti', () => {
    const out = validateSettingsPatch({
      audioQuality: { evil: true }, remotePort: '48484', country: 'it',
      burnSpeed: 9999, normalizeAudio: 'yes', libraryDir: 42, currentUser: 2.5,
      updateUrl: 'http://evil.example/feed', trimSilence: true,
    });
    expect(out).toEqual({ country: 'IT', trimSilence: true });
  });
  it('updateUrl https o loopback passa, vuoto passa', () => {
    expect(validateSettingsPatch({ updateUrl: 'https://example.com/feed' }).updateUrl).toBe('https://example.com/feed');
    expect(validateSettingsPatch({ updateUrl: '' }).updateUrl).toBe('');
    expect(validateSettingsPatch({ updateUrl: 'http://127.0.0.1:9/f' }).updateUrl).toBe('http://127.0.0.1:9/f');
  });
  it('patch non oggetto → {}', () => {
    expect(validateSettingsPatch(null)).toEqual({});
    expect(validateSettingsPatch([1])).toEqual({});
  });
});

describe('validazione TrackRef/argomenti (Fase 1.2)', () => {
  it('sanitizeTrackRef: filePath rimosso, thumbnail solo https, videoId stretto', () => {
    const t = sanitizeTrackRef({
      videoId: 'dQw4w9WgXcQ', title: 'T', artist: 'A', source: 'ytmusic',
      filePath: 'C:\\Windows\\evil.mp3', thumbnail: 'http://192.168.1.1/x.jpg', durationS: 200,
    });
    expect(t?.videoId).toBe('dQw4w9WgXcQ');
    expect(t && 'filePath' in t).toBe(false);
    expect(t?.thumbnail).toBeUndefined();
    expect(sanitizeTrackRef({ videoId: '../etc/passwd', title: 't', artist: 'a' })).toBeNull();
    expect(sanitizeTrackRef({ videoId: 'dQw4w9WgXcQ', title: 'x'.repeat(501), artist: 'a' })).toBeNull();
  });
  it('validateChannelArgs rifiuta forme ostili e caps', () => {
    expect(() => validateChannelArgs(IPC.streamUrl, ['nope'])).toThrow();
    expect(() => validateChannelArgs(IPC.playlistReorder, [1, Array(10_001).fill(1)])).toThrow();
    expect(() => validateChannelArgs(IPC.burnStart, ['audio', 'D:', Array(201).fill({ id: 1 }), 'x'])).toThrow();
    expect(validateChannelArgs(IPC.burnStart, ['audio', 'D:', [{ id: 3, filePath: 'C:\\evil' }], 'CD']))
      .toEqual(['audio', 'D:', [{ id: 3 }], 'CD']);
    expect(() => validateChannelArgs(IPC.libraryListen, [{ score: Number.NaN }])).toThrow();
  });
});
