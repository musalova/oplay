import { describe, it, expect, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', isPackaged: false },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`enc(${s})`),
    decryptString: (b: Buffer) => {
      const s = b.toString();
      if (!s.startsWith('enc(')) throw new Error('bad');
      return s.slice(4, -1);
    },
  },
}));

import { serializeSettings, deserializeSettings, type SecretCrypto } from '../src/main/settings';
import type { Settings } from '../src/shared/types';

const base = {
  libraryDir: 'C:\\Music\\OPLAY', audioQuality: '320', country: 'IT',
  remoteToken: 'tok-admin', spotifyClientSecret: 'sec', spotifyRefreshToken: 'rt',
  lastfmApiKey: 'lfm', spotifyClientId: 'pub',
} as unknown as Settings;

const fake: SecretCrypto = {
  available: () => true,
  encrypt: (s) => Buffer.from(`x${s}`).toString('base64'),
  decrypt: (b64) => Buffer.from(b64, 'base64').toString().slice(1),
};

describe('segreti settings a riposo (Fase 1.6)', () => {
  it('serializza cifrato, deserializza in chiaro, non-segreti intatti', () => {
    const json = serializeSettings(base, fake);
    expect(json).not.toContain('tok-admin');
    expect(json).not.toContain('"sec"');
    expect(json).toContain('enc:v1:');
    expect(json).toContain('pub'); // client id non è segreto
    const { value, hadPlaintextSecrets } = deserializeSettings(JSON.parse(json), fake);
    expect(value.remoteToken).toBe('tok-admin');
    expect(value.spotifyRefreshToken).toBe('rt');
    expect(hadPlaintextSecrets).toBe(false);
  });

  it('file legacy in chiaro: rilevato per la migrazione', () => {
    const { value, hadPlaintextSecrets } = deserializeSettings({ ...base }, fake);
    expect(value.remoteToken).toBe('tok-admin');
    expect(hadPlaintextSecrets).toBe(true);
  });

  it('cifratura non disponibile → fallback chiaro dichiarato, round-trip ok', () => {
    const off: SecretCrypto = { ...fake, available: () => false };
    const json = serializeSettings(base, off);
    expect(json).toContain('tok-admin');
    expect(deserializeSettings(JSON.parse(json), off).value.remoteToken).toBe('tok-admin');
  });

  it('decifratura fallita (altro PC/utente) → segreto vuoto, niente crash', () => {
    const broken: SecretCrypto = { ...fake, decrypt: () => { throw new Error('dpapi'); } };
    const json = serializeSettings(base, fake);
    const { value } = deserializeSettings(JSON.parse(json), broken);
    expect(value.remoteToken).toBe('');
    expect(value.country).toBe('IT');
  });
});
