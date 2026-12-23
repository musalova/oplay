// La matematica di scoring della pipeline stazioni — PURA (P1.5).
// Estratta da recommend.ts: niente rete, niente DB, niente stato esterno.
// Stesso input → stesso output; l'unica fonte di varianza (il jitter di
// selezione) è iniettata esplicitamente, così i test la inchiodano: un edit
// ai pesi che cambia il comportamento fallisce la suite invece di emergere
// come riciclo/fuori-tema in produzione settimane dopo.
//
// CONTRATTO — i pesi non si ritoccano alla leggera. La scala è calibrata:
//   ±0.5  sfumatura dentro la stessa banda di qualità
//   ±0.8..1.1  banda di qualità intera (fonte catalogo, tilt sui gusti)
//   -0.7  malus "artista non verificato" su stazione di genere
//   -2.5  malus stagionale (natale a dicembre): affonda quasi tutto
//   jitter ×0.55  rimescola SOLO i pari merito dentro una banda, mai le bande

export interface ScoreInputs {
  rank?: number;             // posizione nella fonte (0-based, più basso = meglio)
  sources: ReadonlySet<string>;
  artistTaste: number;       // rapporto grezzo peso/max — il clamp ±1 è interno
  tagAffinity: number;       // affinità dei tag artista coi gusti (0..1 e oltre)
  trackAff: number;          // saldo decaduto del brano specifico
  unverified: boolean;       // artista senza classificazione su stazione di genere
  seasonal: boolean;         // titolo stagionale fuori periodo
  seen: boolean;             // già servito (rileva solo nel preScore)
  jitter: number;            // [0,1) iniettato — mai Math.random qui dentro
}

const clamp1 = (x: number): number => Math.max(-1, Math.min(1, x));

// Pre-score economico (fonte+rank, niente rete): decide CHI vale un lookup
// di tag/genere — su pool gonfiati dal refill verificare tutti sforava il
// budget del telefono. I freschi precedono i già-visti a parità di fonte.
export function preScoreCand(i: ScoreInputs): number {
  return (i.rank != null ? 1 - Math.min(1, i.rank / 40) : 0)
    + (i.sources.has('tag') || i.sources.has('tagtracks') ? 1 : 0)
    + (i.sources.has('seed') || i.sources.has('tilt') ? 0.8 : 0)
    + (i.sources.has('rel') ? 0.4 : 0)
    + (i.sources.has('query') ? 0.25 : 0)
    + (i.sources.has('upn') ? 0.15 : 0)
    - (i.seen ? 0.5 : 0);
}

// Score principale: gusto personale + fedeltà al tema + corroborazione tra
// fonti + penalità, con jitter di selezione in coda. Il jitter sta SOTTO la
// distanza tra bande (0.55 < 0.7 minima): invertiti solo i pari merito.
export function scoreCand(i: ScoreInputs): number {
  return (i.rank != null ? 1 - Math.min(1, i.rank / 50) : 0)
    + clamp1(i.artistTaste) * 1.1
    + (i.sources.has('tilt') ? 0.9 : 0)
    + (i.sources.has('tag') || i.sources.has('tagtracks') ? 0.8 : 0)
    + (i.sources.has('upn') ? 0.5 : 0)
    + i.tagAffinity * 0.7
    + i.trackAff * 0.4
    // Accordo tra fonti indipendenti: proposto da catalogo E query E top
    // Deezer = corroborato in tema e qualità, non una comparsa singola.
    + Math.min(1, (i.sources.size - 1) / 2) * 0.5
    + (i.unverified ? -0.7 : 0)
    + (i.seasonal ? -2.5 : 0)
    + i.jitter * 0.55;
}
