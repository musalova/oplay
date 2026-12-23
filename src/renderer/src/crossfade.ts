// Logica pura del crossfade (estratta da PlayerBar per testarla senza DOM):
// volumi della rampa e ricalcolo dell'indice di arrivo se la coda cambia
// durante la dissolvenza (Fase 1.9).

export function rampVolumes(fraction: number, targetOut: number, targetIn: number): { out: number; into: number } {
  const f = Math.min(1, Math.max(0, fraction));
  return { out: (1 - f) * targetOut, into: f * targetIn };
}

// L'indice calcolato a inizio crossfade può diventare stantio (coda
// modificata/rimossa durante i secondi di rampa): a fine dissolvenza si
// ri-cerca il brano per videoId; fallback all'indice originale solo se
// punta ancora allo stesso brano, altrimenti -1 (niente salto a sorpresa).
export function resolveXfadeIndex(
  queue: ReadonlyArray<{ videoId: string }>,
  videoId: string,
  fallback: number,
): number {
  const found = queue.findIndex((t) => t.videoId === videoId);
  if (found >= 0) return found;
  return queue[fallback]?.videoId === videoId ? fallback : -1;
}
