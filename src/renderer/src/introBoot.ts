import { startIntroShowcase } from './bootSplash';

// Entry leggera caricata PRIMA di main.tsx (vedi index.html): il grafo è
// solo bootSplash/introShowcase + URL dei video, niente React/App. Così
// l'overlay intro sostituisce il primo frame poster quasi subito e il
// video parte senza la sequenza vecchia-schermata → logo enorme → video.
// Desktop: startIntroShowcase è un no-op (splash nativo Electron).
startIntroShowcase();
