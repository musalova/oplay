import { describe, it, expect } from 'vitest';
import { isSeasonalTitle } from '../src/shared/taste';

// Il malus/filtro stagionale vale solo se il riconoscimento prende i titoli
// giusti: nel 2024 "Hey Skinny Santa!" (rock'n'roll natalizio) finiva in cima
// alla stazione Rock perché 'santa' non era nella regex.
describe('isSeasonalTitle', () => {
  it('riconosce i classici natalizi', () => {
    for (const t of [
      'Happy Xmas (War Is Over)', 'Last Christmas', 'Jingle Bell Rock',
      'Santa Claus Is Coming to Town', 'Hey Skinny Santa!', 'Santa Baby',
      'Rudolph the Red-Nosed Reindeer', 'Frosty the Snowman', 'Mistletoe',
      'Sleigh Ride', 'Bianco Natale', 'Babbo Natale vienimi incontro',
      'Feliz Navidad', 'O Holy Night',
    ]) expect(isSeasonalTitle(t), t).toBe(true);
  });
  it('non confonde toponimi e titoli ordinari', () => {
    for (const t of [
      'Santa Monica', 'Santa Fe', 'Santa Maria', 'Santa Barbara',
      'Certe notti', 'Vita spericolata', 'Black', 'Livin\' on a Prayer',
      'Holiday', 'The power of love',
    ]) expect(isSeasonalTitle(t), t).toBe(false);
  });
  it('tollera input vuoti', () => {
    expect(isSeasonalTitle('')).toBe(false);
    expect(isSeasonalTitle(null)).toBe(false);
    expect(isSeasonalTitle(undefined)).toBe(false);
  });
});
