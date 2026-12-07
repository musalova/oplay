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
  if (!els.includes(a)) els.push(a);
}

// Chiamato SINCRONAMENTE dentro il gesto utente (tap su brano / play).
// Sicuro anche fuori gesto: il play() viene rifiutato e non succede nulla.
export function primeAudioUnlock(): void {
  for (const a of els) {
    if (unlocked.has(a)) continue;
    if (!a.paused) { unlocked.add(a); continue; } // sta suonando: già sbloccato per definizione
    // Elemento con un brano in pausa: ha già suonato (sbloccato) oppure —
    // caso raro — non ha mai suonato ma non possiamo sovrascrivere lo src
    // senza perdere lo stato di pausa; lo copre resilientPlay al bisogno.
    if (a.dataset.vid) { unlocked.add(a); continue; }
    try {
      const sil = silentWav();
      a.src = sil;
      a.volume = 0;
      const p = a.play();
      void p.then(() => {
        // Race col percorso veloce: se nel frattempo il brano VERO è stato
        // assegnato all'elemento (risoluzione in cache, ~100ms su WiFi),
        // non si tocca NIENTE — il reset ucciderebbe la riproduzione reale.
        if (a.src !== sil) return;
        unlocked.add(a); // sbloccato davvero: il silenzio ha suonato nel gesto
        a.pause();
        a.removeAttribute('src');
        a.load(); // reset: niente clip muto appeso in memoria
        a.volume = 1;
      }).catch(() => { if (a.src === sil) a.volume = 1; });
    } catch { /* elemento non pronto: riprova al prossimo gesto */ }
  }
}

// play() con recupero del rifiuto autoplay: se il browser chiede un gesto,
// il brano riparte al PRIMO tocco dell'utente ovunque nella pagina —
// niente più "in riproduzione" muto e senza errori.
export function resilientPlay(a: HTMLAudioElement | undefined | null): void {
  if (!a) return;
  void a.play().catch((e) => {
    if ((e as DOMException | null)?.name !== 'NotAllowedError') return;
    const retry = () => { void a.play().catch(() => {}); };
    document.addEventListener('pointerdown', retry, { once: true, capture: true });
  });
}
