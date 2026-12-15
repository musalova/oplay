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

import { isAppleMobile } from './platform';
import { eqResume } from './equalizer';

const els: HTMLAudioElement[] = [];
const unlocked = new WeakSet<HTMLAudioElement>();
const retryTokens = new WeakMap<HTMLAudioElement, number>();
let retrySeq = 0;
let silentSrc: string | null = null;
// Elementi in fase di priming (clip silenzioso): gli handler del player e il
// resilientPlay non devono reagire ai loro eventi né ai loro play().
const priming = new WeakSet<HTMLAudioElement>();
// Cleanup dei listener di retry per elemento: un resilientPlay nuovo disarma quello vecchio.
const retryCleanups = new WeakMap<HTMLAudioElement, () => void>();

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

// Vero solo mentre l'elemento sta suonando il clip silenzioso di priming:
// appena PlayerBar assegna lo src vero torna subito falso, senza race.
export function isPrimingAudio(a: HTMLAudioElement | null | undefined): boolean {
  return !!a && priming.has(a) && !!silentSrc && a.src === silentSrc;
}

function cancelRetry(a: HTMLAudioElement): void {
  retryTokens.delete(a);
  retryCleanups.get(a)?.();
  retryCleanups.delete(a);
}

// PlayerBar registra i suoi due elementi (crossfade A/B) al mount.
export function registerAudioElement(a: HTMLAudioElement): void {
  if (els.includes(a)) return;
  els.push(a);
  a.addEventListener('playing', () => {
    if (isPrimingAudio(a)) return; // il clip silenzioso non è uno sblocco dell'utente
    unlocked.add(a);
    cancelRetry(a);
  });
}

// Chiamato SINCRONAMENTE dentro il gesto utente (tap su brano / play).
// Sicuro anche fuori gesto: il play() viene rifiutato e non succede nulla.
// Su iPhone/iPad UN SOLO <audio> può suonare alla volta: il priming tocca
// solo els[0] — un play() su els[1] interromperebbe il brano vero su els[0].
export function primeAudioUnlock(opts?: { targetVid?: string; resume?: boolean }): void {
  eqResume(); // siamo nel gesto: un AudioContext suspended/interrupted si riavvia qui
  const targets = isAppleMobile() ? [els[0]].filter(Boolean) : els;
  for (const a of targets as HTMLAudioElement[]) {
    if (!a.paused && !isPrimingAudio(a)) { unlocked.add(a); continue; } // sta suonando: già sbloccato per definizione
    // Ripresa di un brano già caricato in pausa: il play() DEVE partire in
    // linea nel gesto (prima del useEffect post-paint di React) o iOS lo rifiuta.
    if (opts?.resume && a.src && !isPrimingAudio(a)) {
      void a.play().then(() => { unlocked.add(a); }).catch(() => {});
      continue;
    }
    if (unlocked.has(a) || isPrimingAudio(a)) continue;
    // Lo stesso brano già caricato non si ri-prima: si perderebbero src e
    // posizione. Ma un vid DIVERSO (boot-restore, cambio traccia) va primato:
    // altrimenti il clip nuovo non partirebbe mai su iOS.
    if (a.dataset.vid && a.src && (!opts?.targetVid || a.dataset.vid === opts.targetVid)) continue;
    try {
      const sil = silentWav();
      priming.add(a);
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
        if (a.src !== sil) { priming.delete(a); return; }
        a.pause();
        a.removeAttribute('src');
        a.load(); // reset: niente clip muto appeso in memoria
        priming.delete(a);
      }).catch(() => {
        if (a.src === sil) a.removeAttribute('src');
        priming.delete(a);
      });
    } catch {
      priming.delete(a);
    }
  }
}

const GESTURE_EVENTS = ['touchend', 'click', 'keydown', 'pointerdown'] as const;

// play() con recupero del rifiuto autoplay: se il browser chiede un gesto,
// il brano riparte al PRIMO tocco dell'utente ovunque nella pagina —
// niente più "in riproduzione" muto e senza errori. Il retry è legato allo
// stream tentato (src/videoId) e a shouldRetry: una pausa o un cambio traccia
// nel frattempo NON devono riaccendere l'audio (invariante ghost-play).
export function resilientPlay(a: HTMLAudioElement | undefined | null, shouldRetry: () => boolean = () => true): void {
  if (!a || isPrimingAudio(a)) return; // il clip silenzioso ha già il suo play()
  eqResume();
  cancelRetry(a); // un play nuovo disarma il retry del precedente
  void a.play().catch((e) => {
    if ((e as DOMException | null)?.name !== 'NotAllowedError') return;
    if (typeof document === 'undefined') return;
    const token = ++retrySeq;
    retryTokens.set(a, token);
    const src = a.src;
    const vid = a.dataset.vid ?? '';
    const retry = () => {
      if (retryTokens.get(a) !== token) { cleanup(); return; } // superato da un play più recente
      if (!shouldRetry() || a.src !== src || (a.dataset.vid ?? '') !== vid) {
        retryTokens.delete(a);
        cleanup();
        return;
      }
      eqResume();
      void a.play().then(() => {
        if (retryTokens.get(a) === token) retryTokens.delete(a);
        cleanup();
      }).catch((err) => {
        // Ancora NotAllowedError (es. pointerdown su iOS Safari): i listener
        // RESTANO armati — touchend/click dello stesso tap riprovaranno.
        if ((err as DOMException | null)?.name !== 'NotAllowedError') {
          if (retryTokens.get(a) === token) retryTokens.delete(a);
          cleanup();
        }
      });
    };
    const cleanup = () => {
      for (const ev of GESTURE_EVENTS) document.removeEventListener(ev, retry, true);
      if (retryCleanups.get(a) === cleanup) retryCleanups.delete(a);
    };
    // TUTTI i gesti, senza once: su iOS un pointerdown può dare ancora
    // NotAllowedError e il tap si completa con touchend/click — se il listener
    // si consumasse al primo evento la musica non partirebbe mai.
    for (const ev of GESTURE_EVENTS) document.addEventListener(ev, retry, { capture: true });
    retryCleanups.set(a, cleanup);
  });
}
