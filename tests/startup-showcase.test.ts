import { describe, expect, it } from 'vitest';
import { shouldShowStartupShowcase, splashFinishReason, isSplashReady, shouldRevealSplash, SPLASH_TIMEOUT_MS, SPLASH_READY_TIMEOUT_MS } from '../src/main/splash';
import { validateSettingsPatch } from '../src/main/validate';

describe('startup showcase', () => {
  it('shows by default only on the main desktop launch with the asset present', () => {
    expect(shouldShowStartupShowcase({ enabled: undefined, assetExists: true, isMainDesktopLaunch: true })).toBe(true);
    expect(shouldShowStartupShowcase({ enabled: true, assetExists: true, isMainDesktopLaunch: true })).toBe(true);
    expect(shouldShowStartupShowcase({ enabled: false, assetExists: true, isMainDesktopLaunch: true })).toBe(false);
    expect(shouldShowStartupShowcase({ enabled: true, assetExists: false, isMainDesktopLaunch: true })).toBe(false);
    expect(shouldShowStartupShowcase({ enabled: true, assetExists: true, isMainDesktopLaunch: false })).toBe(false);
  });
  it('recognizes only explicit finish signals from the splash page', () => {
    expect(splashFinishReason('#done')).toBe('done');
    expect(splashFinishReason('#skip')).toBe('skip');
    expect(splashFinishReason('#fallback')).toBe('fallback');
    expect(splashFinishReason('#altro')).toBeNull();
    expect(SPLASH_TIMEOUT_MS).toBeGreaterThan(10_000);
  });
  it('signals ready only for the layout+first-frame hash, not finish hashes', () => {
    expect(isSplashReady('#ready')).toBe(true);
    expect(isSplashReady('#done')).toBe(false);
    expect(isSplashReady('')).toBe(false);
    expect(splashFinishReason('#ready')).toBeNull();
  });
  it('splash is the loading screen: reveal only when renderer ready AND video done/skip', () => {
    expect(shouldRevealSplash({ finishReason: 'done', appReady: false })).toBe(false);
    expect(shouldRevealSplash({ finishReason: 'skip', appReady: false })).toBe(false);
    expect(shouldRevealSplash({ finishReason: null, appReady: true })).toBe(false);
    expect(shouldRevealSplash({ finishReason: 'done', appReady: true })).toBe(true);
    expect(shouldRevealSplash({ finishReason: 'skip', appReady: true })).toBe(true);
    expect(shouldRevealSplash({ finishReason: null, appReady: false, timedOut: true })).toBe(true);
    expect(SPLASH_READY_TIMEOUT_MS).toBeGreaterThan(SPLASH_TIMEOUT_MS);
  });
  it('validates the desktop setting as a boolean', () => {
    expect(validateSettingsPatch({ startupShowcase: false })).toEqual({ startupShowcase: false });
    expect(validateSettingsPatch({ startupShowcase: 'no' })).toEqual({});
  });
});
