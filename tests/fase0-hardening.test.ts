import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// Regression-lock Fase 0 (hardening): release.mjs e generazione codice admin
// non sono importabili come moduli (script con side-effect / electron), si
// verificano le invarianti sul sorgente come gli altri grep-test del repo.
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

describe('release.mjs — niente fallimenti silenziosi', () => {
  const src = read('scripts/release.mjs');
  it('publish GitHub fallito con tutti i token → exit != 0', () => {
    expect(src).toContain('process.exitCode = 1');
  });
  it('upload GitHub in ordine binari→manifest, delete solo prima del re-upload', () => {
    expect(src).toContain('for (const [src, name] of orderedFiles)');
    expect(src).not.toContain('for (const [src, name] of files)');
  });
  it('token mai in argv di curl (header da file config temporaneo)', () => {
    expect(src).toContain("'-K', cfg");
    expect(src).not.toMatch(/'-H', `Authorization: Bearer/);
  });
  it('APK debug fermato prima del publish', () => {
    expect(src).toContain('verifyApkRelease');
    expect(src).toContain('android:debuggable');
    // La chiave release è la vecchia debug: CN=Android Debug NON è un errore
    expect(src).not.toContain('/CN=Android Debug/'); // niente check sul CN: è la chiave release storica
    expect(src.indexOf('verifyApkRelease(join')).toBeLessThan(src.indexOf('publish(feed)'));
  });
});

describe('codice admin generato — almeno 16 caratteri', () => {
  it('generazione iniziale 12 byte (96 bit), rigenerazione idem', () => {
    expect(read('src/main/settings.ts')).toContain('randomBytes(12)');
    expect(read('src/renderer/src/screens/Settings.tsx')).toContain('new Uint8Array(12)');
  });
});
