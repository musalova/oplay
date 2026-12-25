import { describe, expect, it } from 'vitest';
import {
  INTRO_PREF_KEY,
  INTRO_TIMEOUT_MS,
  introShowcaseEnabled,
  setIntroShowcaseEnabled,
  shouldShowIntroShowcase,
} from '../src/renderer/src/introShowcase';

describe('intro showcase telefono/web', () => {
  it('shows on every remote launch by default, never on desktop (native splash there)', () => {
    expect(shouldShowIntroShowcase({ platform: 'remote', enabled: undefined, reducedMotion: false })).toBe(true);
    expect(shouldShowIntroShowcase({ platform: 'remote', enabled: true, reducedMotion: false })).toBe(true);
    expect(shouldShowIntroShowcase({ platform: 'desktop', enabled: true, reducedMotion: false })).toBe(false);
  });
  it('respects the per-device opt-out and reduced motion (static logo fallback)', () => {
    expect(shouldShowIntroShowcase({ platform: 'remote', enabled: false, reducedMotion: false })).toBe(false);
    expect(shouldShowIntroShowcase({ platform: 'remote', enabled: true, reducedMotion: true })).toBe(false);
  });
  it('persists the opt-out per device, default on', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
    };
    expect(introShowcaseEnabled(storage)).toBe(true);
    setIntroShowcaseEnabled(false, storage);
    expect(store.get(INTRO_PREF_KEY)).toBe('0');
    expect(introShowcaseEnabled(storage)).toBe(false);
    setIntroShowcaseEnabled(true, storage);
    expect(introShowcaseEnabled(storage)).toBe(true);
  });
  it('tolerates denied storage with default on', () => {
    const denied = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
    };
    expect(introShowcaseEnabled(denied)).toBe(true);
    expect(() => setIntroShowcaseEnabled(false, denied)).not.toThrow();
  });
  it('has a safety timeout beyond the 10s video', () => {
    expect(INTRO_TIMEOUT_MS).toBeGreaterThan(10_000);
  });
});
