// Sblocco autoplay dei browser (bug reale misurato in produzione: sulla web
// app in 4G i brani non partivano MAI, in WiFi sì). Meccanismo: la risoluzione
// dello stream è asincrona — su rete veloce si chiude in ~1-2s e il play()
// cade ancora nella finestra del gesto utente; su 4G attraverso il relay
// cloud (più round-trip: PoToken, player, media) costa 5-10s, la finestra del
// gesto è scaduta e play() viene rifiutato con NotAllowedError — ingoiato dal
// .catch(() => {}), la UI mostrava "in riproduzione" e non suonava nulla.
//
// Rimedi combinati (standard dei player web seri):
// 1. primeAudioUnlock() — chiamato IN LINEA nel gesto del tap (store.play /
//    toggle): suona ~60ms di silenzio sull'elemento. Da quel momento
//    l'elemento è "sbloccato" per la sessione e i play() programmati —
//    anche secondi dopo, a risoluzione completata — sono consentiti.
// 2. resilientPlay() — sostituisce i play().catch(()=>{}): se il rifiuto è
//    NotAllowedError riprova al PRIMO gesto reale successivo (pointerdown),
//    invece di morire in silenzio con la UI che mente.

const els: HTMLAudioElement[] = [];
const unlocked = new WeakSet<HTMLAudioElement>();
const retryTokens = new WeakMap<HTMLAudioElement, number>();
let retrySeq = 0;
let silentSrc: string | null = null;

function silentWav(): string {
  if (silentSrc) return silentSrc;
  // WAV PCM 8-bit 8kHz mono, ~60ms di silenzio costruito a runtime
  const rate = 8000;
  const n = Math.floor(rate * 0.06);
  const buf = new ArrayBuffer(44 + n);
  const v = new DataView(buf);
  const wr = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  wr(0, 'RIFF'); v.setUint32(4, 36 + n, true); wr(8, 'WAVE'); wr(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
  wr(36, 'data'); v.setUint32(40, n, true);
  for (let i = 0; i < n; i++) v.setUint8(44 + i, 128); // 128 = silenzio in PCM 8-bit unsigned
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  silentSrc = `data:audio/wav;base64,${btoa(bin)}`;
  return silentSrc;
}

// PlayerBar registra i suoi due elementi (crossfade A/B) al mount.
export function registerAudioElement(a: HTMLAudioElement): void {
  if (els.includes(a)) return;
  els.push(a);
  a.addEventListener('playing', () => { unlocked.add(a); retryTokens.delete(a); });
}

// Chiamato SINCRONAMENTE dentro il gesto utente (tap su brano / play).
// Sicuro anche fuori gesto: il play() viene rifiutato e non succede nulla.
export function primeAudioUnlock(): void {
  for (const a of els) {
    if (unlocked.has(a)) continue;
    if (!a.paused) { unlocked.add(a); continue; } // sta suonando: già sbloccato per definizione
    // Un brano già caricato in pausa non si può primare senza perdere src e
    // posizione: il suo play() è sincrono col gesto e lo copre resilientPlay.
    if (a.dataset.vid) continue;
    try {
      const sil = silentWav();
      a.src = sil;
      // Niente volume=0: il PCM è silenzio digitale esatto. Toccare volume qui
      // poteva lasciare il brano vero a volume pieno (o muto) nella race con
      // la risoluzione rapida dello stream.
      const p = a.play();
      void p.then(() => {
        // Il silenzio è partito: l'elemento è sbloccato anche se nel frattempo
        // il brano vero ha già sostituito lo src (race del percorso veloce).
        unlocked.add(a);
        // Se il brano vero è già stato assegnato non si tocca NIENTE — il
        // reset ucciderebbe la riproduzione reale.
        if (a.src !== sil) return;
        a.pause();
        a.removeAttribute('src');
        a.load(); // reset: niente clip muto appeso in memoria
      }).catch(() => {});
    } catch { /* elemento non pronto: riprova al prossimo gesto */ }
  }
}

// play() con recupero del rifiuto autoplay: se il browser chiede un gesto,
// il brano riparte al PRIMO tocco dell'utente ovunque nella pagina —
// niente più "in riproduzione" muto e senza errori. Il retry è legato allo
// stream tentato (src/videoId) e a shouldRetry: una pausa o un cambio traccia
// nel frattempo NON devono riaccendere l'audio (invariante ghost-play).
export function resilientPlay(a: HTMLAudioElement | undefined | null, shouldRetry: () => boolean = () => true): void {
  if (!a) return;
  void a.play().catch((e) => {
    if ((e as DOMException | null)?.name !== 'NotAllowedError') return;
    if (typeof document === 'undefined') return;
    const token = ++retrySeq;
    retryTokens.set(a, token);
    const src = a.src;
    const vid = a.dataset.vid ?? '';
    const retry = () => {
      if (retryTokens.get(a) !== token) return; // superato da un play più recente
      retryTokens.delete(a);
      if (!shouldRetry()) return;
      if (a.src !== src || (a.dataset.vid ?? '') !== vid) return;
      void a.play().catch(() => {});
    };
    document.addEventListener('pointerdown', retry, { once: true, capture: true });
  });
}
