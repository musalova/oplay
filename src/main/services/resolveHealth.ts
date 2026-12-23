// Circuit breaker delle risoluzioni YouTube (dicembre 2026).
//
// Perché esiste: i burst di tarpitting sono quasi settimanali — YouTube
// risponde alle search con lentezze volute (15-18s) o errori invece che con
// rifiuti netti. In quelle finestre OGNI tentativo brucia 15-18s di timeout
// e contribuisce a sua volta al rate-limit: il martellamento alimenta il
// tarpit che lo causa. Le generazioni stazioni sono il martello principale
// (batch da 30+ risoluzioni); il playback resta sempre libero di tentare
// (l'utente aspetta) — qui si taglia solo il lavoro di non urgente.
//
// Semantica degli esiti: 'ok' = YouTube ha RISPOSTO (anche con zero
// risultati — prova che la rete passa); 'fail' = timeout/errore, esito
// ignoto. 5 fallimenti consecutivi → cooldown di 10 minuti in cui le
// risoluzioni batch non partono nemmeno: i candidati restano senza videoId
// e le scalette si servono dalla cache esistente. Il primo successo
// riporta tutto a zero.

const TRIP_CONSEC = 5;
const COOLDOWN_MS = 10 * 60_000;

let consecFails = 0;
let pausedUntil = 0;

export function noteResolveOutcome(ok: boolean): void {
  if (ok) { consecFails = 0; return; }
  consecFails++;
  if (consecFails >= TRIP_CONSEC && pausedUntil < Date.now()) {
    pausedUntil = Date.now() + COOLDOWN_MS;
    console.log(`[breaker] ${consecFails} risoluzioni fallite di fila — pausa ${COOLDOWN_MS / 60000}min (tarpitting?)`);
  }
}

export function resolutionsPaused(): boolean {
  return Date.now() < pausedUntil;
}

// Per diagnosi/report: quanto manca allo sblocco e quanti fallimenti consecutivi.
export function breakerState(): { consecFails: number; pausedForMs: number } {
  return { consecFails, pausedForMs: Math.max(0, pausedUntil - Date.now()) };
}
