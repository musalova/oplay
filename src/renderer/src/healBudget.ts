// Budget di auto-riparazione degli stream — logica pura, testata in
// tests/heal-budget.test.ts. Regola di fondo: la riparazione vale quando la
// colpa è della RETE, non dello stream.
//
//   · brano mai partito (playedS < 30): lo stream è probabilmente difettoso —
//     UNA riparazione per 6h. Insistere brucia secondi di silenzio a ogni
//     passaggio della coda.
//   · brano che aveva già suonato ≥30s: lo stream FUNZIONAVA — la colpa è
//     quasi certamente della connessione (4G ballerino, WiFi che cade, URL
//     che smette di servire a metà). Fino a 3 riparazioni in finestra 1h:
//     senza, una singola caduta di rete a metà brano perdeva la traccia e
//     tre di fila fermavano la musica (freno failStreak).
//
// Il conteggio generoso non resetta quello strict e viceversa: un brano che
// muore sempre presto resta strict anche se una volta è arrivato a 30s per
// buffering fortunato — la rolling window dei 3/h copre entrambi i casi.

export interface HealRec {
  heals: number[];   // timestamp delle riparazioni nella finestra rolling (1h)
  strictAt: number;  // timestamp dell'ultima riparazione strict (mai partito)
}

export const HEAL_STRICT_TTL_MS = 6 * 3600_000;
export const HEAL_WINDOW_MS = 3600_000;
export const HEAL_GENEROUS_MAX = 3;
export const HEAL_GENEROUS_PLAYED_S = 30;

// Decide se una riparazione è consentita ORA per un brano che ha suonato
// `playedS` secondi. Se sì, restituisce anche il record aggiornato da
// conservare (la mutazione è volutamente a carico del caller).
export function healAllowance(rec: HealRec | undefined, playedS: number, now: number): { ok: boolean; next: HealRec } {
  const heals = (rec?.heals ?? []).filter((t) => now - t < HEAL_WINDOW_MS);
  const strictAt = rec?.strictAt ?? 0;
  const generous = playedS >= HEAL_GENEROUS_PLAYED_S;
  if (generous) {
    if (heals.length >= HEAL_GENEROUS_MAX) return { ok: false, next: { heals, strictAt } };
    return { ok: true, next: { heals: [...heals, now], strictAt } };
  }
  if (strictAt && now - strictAt < HEAL_STRICT_TTL_MS) return { ok: false, next: { heals, strictAt } };
  return { ok: true, next: { heals: [...heals, now], strictAt: now } };
}
