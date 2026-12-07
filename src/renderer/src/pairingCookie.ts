// Cookie-ponte per iPhone/iPad: le web app aggiunte alla schermata Home di
// iOS hanno localStorage/IndexedDB ISOLATI da Safari, ma ricevono una copia
// dei cookie presenti al momento dell'installazione. Il pairing vive
// normalmente in localStorage: senza questo ponte chi si collega in Safari e
// poi crea l'icona troverebbe una web app spaiata (e su http://LAN la camera
// web non è disponibile per ri-pairare). Il cookie NON è una credenziale
// accettata dal server: serve solo a travasare la conf nel container della
// web app al primo avvio, poi resta ininfluente.
export interface PairCookiePayload {
  base: string;
  token: string;
  user: number;
  devBound: boolean;
  pick: boolean; // pairing riscattato ma profilo non ancora scelto
}

export const PAIR_COOKIE_NAME = 'mh-pair-v1';

const b64urlEncode = (s: string): string => {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const b64urlDecode = (s: string): string | null => {
  try {
    const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  } catch { return null; }
};

// La base del pairing è sempre una origin http(s) pulita: niente credenziali,
// path o query dentro un cookie che deve restare piccolo e predicibile.
export function normalizePairBase(base: unknown): string | null {
  if (typeof base !== 'string' || base.length > 160) return null;
  try {
    const u = new URL(base.replace(/\/+$/, ''));
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password) return null;
    return u.origin;
  } catch { return null; }
}

const validToken = (t: unknown): t is string =>
  typeof t === 'string' && t.length >= 4 && t.length <= 256 && !/[\s;=]/.test(t);

export function encodePairCookie(p: PairCookiePayload): string {
  const base = normalizePairBase(p.base);
  if (!base || !validToken(p.token)) return '';
  return `v1.${b64urlEncode(JSON.stringify({
    b: base,
    t: p.token,
    u: Math.max(1, Math.floor(p.user) || 1),
    d: p.devBound ? 1 : 0,
    p: p.pick ? 1 : 0,
  }))}`;
}

export function decodePairCookie(raw: string | null | undefined): PairCookiePayload | null {
  if (!raw || !raw.startsWith('v1.') || raw.length > 1200) return null;
  const text = b64urlDecode(raw.slice(3));
  if (!text) return null;
  try {
    const j = JSON.parse(text) as { b?: unknown; t?: unknown; u?: unknown; d?: unknown; p?: unknown };
    const base = normalizePairBase(j.b);
    if (!base || !validToken(j.t)) return null;
    const user = typeof j.u === 'number' && Number.isFinite(j.u) ? Math.max(1, Math.floor(j.u)) : 1;
    return { base, token: j.t, user, devBound: j.d === 1, pick: j.p === 1 };
  } catch { return null; }
}
