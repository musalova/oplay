// Fase 2.2: sanitize filename / formatter / M3U unificati — comportamento
// identico alle vecchie copie per i nomi normali, edge case Windows coperti.
import { describe, it, expect } from 'vitest';
import { sanitizeFilename } from '../src/shared/filename';
import { formatDuration, formatMinutes, formatCount } from '../src/shared/format';
import { buildM3u, m3uFileName } from '../src/shared/m3u';
import { safeUploadName } from '../src/main/remoteGuards';

describe('sanitizeFilename', () => {
  it('nomi normali invariati (parità con le vecchie copie)', () => {
    expect(sanitizeFilename('Vasco Rossi - Albachiara')).toBe('Vasco Rossi - Albachiara');
    expect(sanitizeFilename('AC/DC: Live?')).toBe('ACDC Live');
    expect(sanitizeFilename('  spazi   multipli  ')).toBe('spazi multipli');
    expect(sanitizeFilename('Città perché')).toBe('Città perché');
  });
  it('caratteri illegali e di controllo rimossi', () => {
    expect(sanitizeFilename('a<b>c:d"e/f\\g|h?i*j')).toBe('abcdefghij');
    expect(sanitizeFilename('a\x00b\x1fc\x7fd')).toBe('abcd');
  });
  it('nomi riservati Windows neutralizzati, estensione preservata', () => {
    expect(sanitizeFilename('CON')).toBe('CON_');
    expect(sanitizeFilename('aux.mp3')).toBe('aux_.mp3');
    expect(sanitizeFilename('COM1 - Live')).toBe('COM1 - Live'); // non è il device
    expect(sanitizeFilename('console')).toBe('console');
  });
  it('punti e spazi finali rimossi', () => {
    expect(sanitizeFilename('Titolo...')).toBe('Titolo');
    expect(sanitizeFilename('Titolo. . ')).toBe('Titolo');
  });
  it('troncamento senza spezzare surrogate, tetto byte UTF-8', () => {
    const emoji = '🎵'.repeat(200);
    const out = sanitizeFilename(emoji);
    expect([...out].length).toBeLessThanOrEqual(120);
    expect(new TextEncoder().encode(out).length).toBeLessThanOrEqual(200);
    expect(out.endsWith('\uD83C')).toBe(false); // niente metà surrogato
    expect(sanitizeFilename('a'.repeat(300))).toHaveLength(120);
    expect(sanitizeFilename('a'.repeat(300), { maxLength: 80 })).toHaveLength(80);
  });
  it('fallback se non resta nulla', () => {
    expect(sanitizeFilename('???')).toBe('');
    expect(sanitizeFilename('???', { fallback: 'Traccia' })).toBe('Traccia');
    expect(sanitizeFilename('')).toBe('');
  });
});

describe('safeUploadName (sanitize unico)', () => {
  it('nome lungo: estensione mai tagliata dal tetto 150', () => {
    const out = safeUploadName(`${'a'.repeat(200)}.mp3`);
    expect(out).not.toBeNull();
    expect(out!.endsWith('.mp3')).toBe(true);
    expect(out!.length).toBeLessThanOrEqual(150);
  });
  it('stem riservato neutralizzato', () => {
    expect(safeUploadName('CON.mp3')).toBe('CON_.mp3');
  });
});

describe('formatter unificati', () => {
  it('formatDuration: m:ss e fallback del chiamante', () => {
    expect(formatDuration(65)).toBe('1:05');
    expect(formatDuration(3600)).toBe('60:00');
    expect(formatDuration(0)).toBe('');
    expect(formatDuration(undefined, '—')).toBe('—');
    expect(formatDuration(0, '0:00')).toBe('0:00');
  });
  it('formatMinutes / formatCount', () => {
    expect(formatMinutes(45)).toBe('45 min');
    expect(formatMinutes(605)).toBe('10h 5m');
    expect(formatCount(3)).toBe('3');
    expect(formatCount(3.25)).toBe('3.3');
  });
});

describe('buildM3u unificato', () => {
  const tracks = [
    { artist: 'A', title: 'Uno', durationS: 61.6, filePath: 'C:\\Music\\uno.mp3', videoId: 'abc123' },
    { artist: 'B', title: 'Due', durationS: undefined, filePath: '', videoId: 'local:x' },
  ];
  it('locator path (desktop/headless): salta senza file, CRLF', () => {
    expect(buildM3u('Mix', tracks, (t) => t.filePath || null))
      .toBe('#EXTM3U\r\n#PLAYLIST:Mix\r\n#EXTINF:62,A - Uno\r\nC:\\Music\\uno.mp3');
  });
  it('locator URL (telefono): salta videoId non-YouTube', () => {
    expect(buildM3u('Mix', tracks, (t) => (t.videoId && !t.videoId.includes(':') ? `https://music.youtube.com/watch?v=${t.videoId}` : null)))
      .toContain('https://music.youtube.com/watch?v=abc123');
  });
  it('newline nei metadati non inietta righe', () => {
    const out = buildM3u('Mix\n#EXTINF:0,hack', [{ artist: 'A\r\nB', title: 'T', durationS: 1 }], () => 'x.mp3');
    expect(out.split('\r\n')).toHaveLength(4);
    expect(out).not.toContain('\n#EXTINF:0,hack');
  });
  it('m3uFileName', () => {
    expect(m3uFileName('I miei mix')).toBe('I miei mix.m3u8');
    expect(m3uFileName('???')).toBe('playlist.m3u8');
    expect(m3uFileName('CON')).toBe('CON_.m3u8');
  });
});
