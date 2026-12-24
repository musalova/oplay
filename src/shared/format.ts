// Formatter di presentazione — UNICA implementazione (Fase 2.2).
// Prima la durata m:ss era copiata in 6 componenti con fallback diversi
// ('—', '', '0:00') e i minuti "Xh Ym" in 3 file identici.

/** Durata in secondi → "m:ss". Valori assenti/zero → fallback del chiamante. */
export function formatDuration(s?: number, fallback = ''): string {
  return s ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : fallback;
}

/** Minuti totali → "45 min" sotto le 10 ore, "12h 5m" sopra. */
export function formatMinutes(m: number): string {
  return m >= 600 ? `${Math.floor(m / 60)}h ${Math.round(m % 60)}m` : `${Math.round(m)} min`;
}

/** Conteggio con al massimo un decimale, intero senza ".0". */
export function formatCount(n: number): string {
  return Math.round(n) === n ? `${n}` : n.toFixed(1);
}
