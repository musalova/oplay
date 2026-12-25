import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  INTRO_PREF_KEY,
  INTRO_READY_TIMEOUT_MS,
  shouldRevealIntro,
  introOrientationForViewport,
  introShowcaseEnabled,
  introVideoSrcForOrientation,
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
  it('picks the vertical video in portrait and 16:9 in landscape', () => {
    expect(introOrientationForViewport(390, 844)).toBe('portrait');
    expect(introOrientationForViewport(844, 390)).toBe('landscape');
    expect(introOrientationForViewport(800, 800)).toBe('landscape');
    expect(introOrientationForViewport(0, 844)).toBe('landscape');
    const sources = { portrait: 'verticale.mp4', landscape: 'showcase.mp4' };
    expect(introVideoSrcForOrientation('portrait', sources)).toBe('verticale.mp4');
    expect(introVideoSrcForOrientation('landscape', sources)).toBe('showcase.mp4');
  });
  it('video is the loading screen: reveal only when app ready AND video done/skip', () => {
    expect(shouldRevealIntro({ appReady: false, videoDone: true, skipRequested: false })).toBe(false);
    expect(shouldRevealIntro({ appReady: false, videoDone: false, skipRequested: true })).toBe(false);
    expect(shouldRevealIntro({ appReady: true, videoDone: false, skipRequested: false })).toBe(false);
    expect(shouldRevealIntro({ appReady: true, videoDone: true, skipRequested: false })).toBe(true);
    expect(shouldRevealIntro({ appReady: true, videoDone: false, skipRequested: true })).toBe(true);
    expect(shouldRevealIntro({ appReady: false, videoDone: false, skipRequested: false, timedOut: true })).toBe(true);
    expect(INTRO_READY_TIMEOUT_MS).toBeGreaterThan(10_000);
  });
  it('video element stays invisible until playing (no WebView default poster)', () => {
    // Android WebView prima del primo frame dipinge il suo poster di
    // default (grigio, anello+triangolo neri stirati): il video deve
    // essere opacity 0 finche .playing, poster DOM sopra di lui.
    const html = readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
    expect(html).toMatch(/#intro-showcase \.intro-video \{[^}]*opacity: 0;/);
    expect(html).toMatch(/#intro-showcase\.playing \.intro-video \{ opacity: 1; \}/);
    expect(html).toMatch(/#intro-showcase \.intro-poster \{[^}]*z-index: 1;/);
    expect(html).not.toContain('video.poster =');
  });
});
