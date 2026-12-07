import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { decodePairCookie, encodePairCookie, normalizePairBase } from '../src/renderer/src/pairingCookie';
import { isAppleMobileNav, isHomeScreenAppNav } from '../src/renderer/src/platform';

describe('cookie-ponte iOS Safari → web app Home-screen', () => {
  const payload = { base: 'http://192.168.1.20:48484/', token: 'token-device_base64url-123', user: 3, devBound: true, pick: true };

  it('roundtrip completo, con normalizzazione della base e flag pick', () => {
    const raw = encodePairCookie(payload);
    expect(raw.startsWith('v1.')).toBe(true);
    expect(decodePairCookie(raw)).toEqual({ ...payload, base: 'http://192.168.1.20:48484' });
  });

  it('sopravvive a token/base64url e non usa caratteri illegali nel cookie', () => {
    const raw = encodePairCookie({ ...payload, token: 'Abc_DEF-0123456789.xyz' });
    expect(raw).toMatch(/^v1\.[A-Za-z0-9_-]+$/);
    expect(decodePairCookie(raw)?.token).toBe('Abc_DEF-0123456789.xyz');
  });

  it('rifiuta payload malformati, credenziali in URL o valori enormi', () => {
    expect(decodePairCookie('')).toBeNull();
    expect(decodePairCookie('v1.not-json')).toBeNull();
    expect(decodePairCookie(`v1.${'A'.repeat(1300)}`)).toBeNull();
    expect(encodePairCookie({ ...payload, base: 'http://user:pass@192.168.1.20:48484' })).toBe('');
    expect(encodePairCookie({ ...payload, token: 'token con spazi' })).toBe('');
    expect(normalizePairBase('file:///tmp/app')).toBeNull();
  });
});

describe('rilevamento iPhone/iPad', () => {
  it('riconosce iPhone classico e iPadOS in modalità desktop', () => {
    expect(isAppleMobileNav({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15' })).toBe(true);
    expect(isAppleMobileNav({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 5 })).toBe(true);
    expect(isAppleMobileNav({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 0 })).toBe(false);
    expect(isAppleMobileNav({ userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 8)' })).toBe(false);
  });

  it('riconosce la web app installata sia dal flag Apple sia dal display-mode', () => {
    expect(isHomeScreenAppNav({ standalone: true })).toBe(true);
    expect(isHomeScreenAppNav({}, true)).toBe(true);
    expect(isHomeScreenAppNav({}, false)).toBe(false);
  });
});

describe('markup PWA iOS', () => {
  it('dichiara icona Apple, titolo e modalità web app', () => {
    const html = readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
    expect(html).toContain('rel="apple-touch-icon"');
    expect(html).toContain('href="./apple-touch-icon.png"');
    expect(html).toContain('name="apple-mobile-web-app-capable" content="yes"');
    expect(html).toContain('name="apple-mobile-web-app-title" content="OPLAY"');
    expect(html).toContain('viewport-fit=cover');
  });

  it('il manifest resta installabile in standalone con icone PNG', () => {
    const manifest = JSON.parse(readFileSync(new URL('../src/renderer/public/manifest.webmanifest', import.meta.url), 'utf8')) as {
      display?: string; start_url?: string; icons?: { src: string }[];
    };
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBeTruthy();
    expect(manifest.icons?.some((i) => i.src.includes('icon-192.png'))).toBe(true);
    expect(manifest.icons?.some((i) => i.src.includes('icon-512.png'))).toBe(true);
  });
});
