// Risoluzione stream nel renderer per conto del main (download diretti).
// Perché esiste: la catena diretta PoToken (youtubei.js + BotGuard) ha
// bisogno del DOM e vive nel renderer; gli URL googlevideo che produce sono
// IP-bound — il renderer del PC esce dallo STESSO IP del processo main,
// quindi i byte scaricati in main con quegli URL sono validi. In questo modo
// anche i download avviati dal telefono (o ripresi dalla coda persistente)
// ereditano la catena diretta invece della cascata yt-dlp gated.
//
// Round-trip: il main spedisce dl:resolveReq {reqId, videoId} SOLO alla
// finestra locale (mai ai client remoti — risolverebbero dal loro IP,
// inutilizzabile); il renderer risponde con invoke dl:resolveReply.

import { randomUUID } from 'crypto';

export interface RendererStream {
  url: string;
  mime?: string;
}

type SenderFn = (channel: string, payload: unknown) => void;
let sendLocal: SenderFn | null = null;
const pending = new Map<string, (r: RendererStream | null) => void>();

// Il sender deve essere LOCAL-only (win.webContents.send), non il broadcast
// che include i client remoti: l'URL risolto è valido solo per l'IP del PC.
export function setRendererResolveSender(fn: SenderFn): void {
  sendLocal = fn;
}

// Handler del canale dl:resolveReply (registrato nella mappa handlers).
export function handleResolveReply(payload: unknown): void {
  const p = payload as { reqId?: string; url?: string; mime?: string };
  if (!p?.reqId) return;
  const settle = pending.get(p.reqId);
  if (!settle) return;
  pending.delete(p.reqId);
  settle(p.url ? { url: p.url, mime: p.mime } : null);
}

// null = irrisolvibile in renderer (finestra assente, cascata morta, timeout):
// il chiamante ripiega sulla cascata yt-dlp. Il timeout è generoso perché
// la cascata client paga qualche secondo a freddo, ma non infinito — un
// download non deve mai restare appeso alla risoluzione.
export async function resolveInRenderer(videoId: string, timeoutMs = 45_000): Promise<RendererStream | null> {
  if (!sendLocal || !videoId || videoId.startsWith('audius:')) return null;
  const reqId = randomUUID();
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      pending.delete(reqId);
      resolve(null);
    }, timeoutMs);
    pending.set(reqId, (r) => { clearTimeout(t); resolve(r); });
    try {
      sendLocal!('dl:resolveReq', { reqId, videoId });
    } catch {
      clearTimeout(t);
      pending.delete(reqId);
      resolve(null);
    }
  });
}
