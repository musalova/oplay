import { describe, it, expect } from 'vitest';
import { planLibraryMigration, rewritePathUnder } from '../src/main/libMigration';

const FRESH = 'C:\\Users\\u\\Music\\OPLAY';
const LEGACY = 'C:\\Users\\u\\Music\\MasterHype';

describe('planLibraryMigration', () => {
  it('migra chi non ha mai personalizzato e ha musica nella vecchia', () => {
    expect(planLibraryMigration(undefined, FRESH, LEGACY, { legacyExists: true, freshExists: false, freshEmpty: false }))
      .toEqual({ action: 'migrate' });
  });

  it('migra anche se in settings c\'era il vecchio default persistito', () => {
    expect(planLibraryMigration(LEGACY, FRESH, LEGACY, { legacyExists: true, freshExists: false, freshEmpty: false }))
      .toEqual({ action: 'migrate' });
  });

  it('chi ha personalizzato la cartella la tiene — niente migrazione', () => {
    expect(planLibraryMigration('D:\\LaMiaMusica', FRESH, LEGACY, { legacyExists: true, freshExists: false, freshEmpty: false }))
      .toEqual({ action: 'none' });
  });

  it('senza cartella vecchia non c\'è niente da migrare (installazione fresca)', () => {
    expect(planLibraryMigration(undefined, FRESH, LEGACY, { legacyExists: false, freshExists: false, freshEmpty: false }))
      .toEqual({ action: 'none' });
  });

  it('entrambe presenti con nuova vuota: pulisce e migra', () => {
    expect(planLibraryMigration(undefined, FRESH, LEGACY, { legacyExists: true, freshExists: true, freshEmpty: true }))
      .toEqual({ action: 'migrate-clean-fresh' });
  });

  it('entrambe presenti con nuova popolata: migrazione già avvenuta, non tocca niente', () => {
    expect(planLibraryMigration(undefined, FRESH, LEGACY, { legacyExists: true, freshExists: true, freshEmpty: false }))
      .toEqual({ action: 'none' });
  });

  it('già sul nuovo default persistito: niente da fare', () => {
    expect(planLibraryMigration(FRESH, FRESH, LEGACY, { legacyExists: true, freshExists: true, freshEmpty: false }))
      .toEqual({ action: 'none' });
  });
});

describe('rewritePathUnder', () => {
  it('riscrive i file direttamente nella cartella', () => {
    expect(rewritePathUnder(`${LEGACY}\\Brano.mp3`, LEGACY, FRESH)).toBe(`${FRESH}\\Brano.mp3`);
  });

  it('riscrive i file in sottocartelle preservando il resto', () => {
    expect(rewritePathUnder(`${LEGACY}\\sub\\dir\\Brano.mp3`, LEGACY, FRESH)).toBe(`${FRESH}\\sub\\dir\\Brano.mp3`);
  });

  it('la cartella stessa (caso limite) viene mappata sulla nuova', () => {
    expect(rewritePathUnder(LEGACY, LEGACY, FRESH)).toBe(FRESH);
  });

  it('tollerante al caso (Windows è case-insensitive)', () => {
    expect(rewritePathUnder('c:\\users\\u\\music\\masterhype\\Brano.mp3', LEGACY, FRESH)).toBe(`${FRESH}\\Brano.mp3`);
  });

  it('tollerante ai separatori forward-slash', () => {
    expect(rewritePathUnder('C:/Users/u/Music/MasterHype/Brano.mp3', LEGACY, FRESH)).toBe(`${FRESH}/Brano.mp3`);
  });

  it('NON riscrive directory sorelle con prefisso comune (MasterHypeExtra)', () => {
    expect(rewritePathUnder('C:\\Users\\u\\Music\\MasterHypeExtra\\Brano.mp3', LEGACY, FRESH)).toBeUndefined();
  });

  it('NON riscrive path fuori dalla libreria', () => {
    expect(rewritePathUnder('D:\\Altrove\\Brano.mp3', LEGACY, FRESH)).toBeUndefined();
  });
});
