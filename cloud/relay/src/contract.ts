// Contratto condiviso del relay: tenuto fuori dal modulo entrypoint perché
// workerd interpreta ogni export del main come handler/binding e rifiuta le
// costanti. Test e Worker importano da qui.

export const CLIENT_HEADER = 'x-oplay-client';
export const CLIENT_VALUE = 'oplay-relay-client/1';
export const MAX_TARGET_LENGTH = 8192;

export const EXACT_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'suggestqueries-clients6.youtube.com',
  'youtubei.googleapis.com',
  'jnn-pa.googleapis.com',
  'www.gstatic.com',
  'ssl.gstatic.com',
]);

export function hostAllowed(host: string): boolean {
  const h = host.toLowerCase();
  return EXACT_HOSTS.has(h)
    || h.endsWith('.googlevideo.com')
    || h.endsWith('.ytimg.com');
}

export function isYouTubeHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === 'youtube.com' || h.endsWith('.youtube.com') || h === 'youtubei.googleapis.com';
}

export function isGoogleVideoHost(host: string): boolean {
  return host.toLowerCase().endsWith('.googlevideo.com');
}

export function targetAllowed(raw: string, media = false): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password) return false;
    if ((u.port && u.port !== '443') || u.href.length > MAX_TARGET_LENGTH) return false;
    if (!hostAllowed(u.hostname)) return false;
    return media ? isGoogleVideoHost(u.hostname) : true;
  } catch {
    return false;
  }
}
