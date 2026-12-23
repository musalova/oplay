// Risoluzione della sorgente audio di una traccia (estratto da PlayerBar):
// file scaricato SUL telefono (IndexedDB, funziona anche senza rete), poi
// file della libreria (media:// su desktop, http://<pc>/media sul telefono),
// infine stream remoto con auto-riparazione (se il videoId è difettoso il
// main ne trova un altro da solo).
import type { LibraryTrack, TrackRef } from '../../shared/types';
import { api, mediaUrl, isRemote } from './api';
import { phoneAudioUrlFor } from './phoneLocal';
import { isOnline, retryNow } from './remote';

// signal (Fase 1.9): uno skip rapido abortisce la risoluzione stantia ai
// confini tra stadi — l'IPC verso il main non è abortibile, ma il risultato
// di una risoluzione superata non deve più proseguire nella cascata.
export const srcOf = async (
  t: TrackRef & { local?: boolean },
  skipPc = false,
  signal?: AbortSignal,
): Promise<{ url: string; videoId: string; healed: boolean; local?: boolean }> => {
  signal?.throwIfAborted();
  const lib = t as LibraryTrack;
  // Telefono: prova SEMPRE la copia su IndexedDB — per id libreria O per id
  // sintetico del videoId (brani scaricati fuori dalla libreria). Una get è
  // economica e l'URL è in cache: niente race con phoneInit, niente stale.
  if (isRemote()) {
    const u = await phoneAudioUrlFor(t);
    signal?.throwIfAborted();
    if (u) return { url: u, videoId: t.videoId, healed: false, local: true };
  }
  // File sul PC: solo se il PC risponde — offline l'<audio> resterebbe appeso
  // ~20s su un URL morto prima dell'errore. YouTube diretto è la via giusta.
  if (!skipPc && lib.filePath && lib.id && (!isRemote() || isOnline())) {
    const url = mediaUrl('audio', lib.id);
    if (!isRemote()) return { url, videoId: t.videoId, healed: false, local: true };
    // Finestra probe: isOnline() può essere ancora true col PC appena morto —
    // un audio element ci metterebbe ~20-60s a dichiarare l'errore. Ping
    // range 0-0 (3s): serve una risposta ok/404 dal PC VERO — il service
    // worker risponde 503/502 (auth mancante, PC giù) anche con fetch
    // riuscita, e contava come "vivo" portando <audio> su un URL morto.
    // Il 404 è una risposta del server (traccia mancante = errore normale
    // del brano); probe fallita/non-ok = PC non affidabile → kick del
    // probe ufficiale + risoluzione diretta, senza i 10s di call().
    const ac = new AbortController();
    const tmr = setTimeout(() => ac.abort(), 3000);
    try {
      const res = await fetch(url, {
        headers: { Range: 'bytes=0-0' },
        signal: signal ? AbortSignal.any([ac.signal, signal]) : ac.signal,
      });
      if (!res.ok && res.status !== 404) throw new Error(`probe ${res.status}`);
      return { url, videoId: t.videoId, healed: false, local: true };
    } catch (e) {
      if (signal?.aborted) throw e; // skip: non è un PC morto, è una risoluzione stantia
      retryNow(); // aggiorna isOnline() reale; intanto non fidiamoci più del PC
      const { directPlayStream } = await import('./direct');
      return directPlayStream(t.videoId, t.artist, t.title);
    } finally { clearTimeout(tmr); }
  }
  // Stream sul telefono: risoluzione DIRETTA anche in pairing LAN.
  // Misurato sul sistema reale: la risoluzione del PC costa 2.5-5.5s a freddo
  // per brano (processo yt-dlp spawnato) mentre quella diretta costa ~1s —
  // e produce URL IP-locked all'IP del telefono PER COSTRUZIONE (quelli del
  // PC restano validi solo su LAN IPv4 o stesso /64 IPv6; via Tailscale/4G
  // sono 403 secchi). Il PC resta fallback di robustezza: se la diretta
  // fallisce (rete mobile bot-gated, BotGuard morto) playStream server-side
  // ha l'auto-riparazione con ricerca di video alternativi.
  if (isRemote()) {
    const { directPlayStream } = await import('./direct');
    signal?.throwIfAborted();
    try {
      return await directPlayStream(t.videoId, t.artist, t.title);
    } catch (e) {
      // PC irraggiungibile: non c'è un secondo livello — l'errore della
      // diretta è la diagnosi corretta e risale al gestore del player.
      if (!isOnline()) throw e;
      return api().yt.playStream(t.videoId, t.artist, t.title).catch(() => { throw e; });
    }
  }
  // Desktop: catena diretta con PoToken (stessa del telefono) — misurato
  // ~1s a risolvere contro i 2.5-5.5s del processo yt-dlp spawnato, e soprattutto
  // gli URL non sono bot-gated: il gating YouTube (stream che muore dopo ~1MB
  // o a metà brano) colpisce i client senza token, cioè TUTTA la cascata
  // yt-dlp. Il server locale resta come ripiego (auto-riparazione server-side,
  // cache condivisa) se la diretta fallisce del tutto.
  // Kill-switch operativo 'mh-stream-via-pc': se Google rompesse la catena
  // diretta si torna alla risoluzione del PC senza aspettare una release
  // (lo usano anche gli audit CDP per stubbare gli stream via IPC).
  let viaPc = false;
  try { viaPc = localStorage.getItem('mh-stream-via-pc') === '1'; } catch { /* storage off */ }
  if (viaPc) return api().yt.playStream(t.videoId, t.artist, t.title);
  try {
    const { directPlayStream } = await import('./direct');
    signal?.throwIfAborted();
    return await directPlayStream(t.videoId, t.artist, t.title);
  } catch (e) {
    return api().yt.playStream(t.videoId, t.artist, t.title).catch(() => { throw e; });
  }
};
