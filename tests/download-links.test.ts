import { describe, expect, it } from 'vitest';
import { shareLinks } from '../src/shared/downloadLinks';

describe('link pubblici di download', () => {
  it('derivano tutti dal relay base senza slash duplicati', () => {
    const l = shareLinks('https://oplay-relay.oplay-music.workers.dev/');
    expect(l.hub).toBe('https://oplay-relay.oplay-music.workers.dev/download');
    expect(l.android).toBe('https://oplay-relay.oplay-music.workers.dev/dl/android');
    expect(l.windows).toBe('https://oplay-relay.oplay-music.workers.dev/dl/windows');
    expect(l.webapp).toBe('https://oplay-relay.oplay-music.workers.dev/');
    expect(l.guida).toBe('https://oplay-relay.oplay-music.workers.dev/guida');
  });

  it('nessuna versione dentro gli URL: restano validi tra una release e l\'altra', () => {
    const l = shareLinks('https://relay.example');
    for (const url of Object.values(l)) {
      expect(url).not.toMatch(/\d+\.\d+\.\d+/);
      expect(url).not.toContain('OPLAY-Setup');
    }
  });
});
