// Rilevamento piattaforma lato renderer. iPadOS ≥13 si dichiara spesso come
// "MacIntel": si distingue col multitouch. Queste funzioni pure sono testabili
// senza stubbare il navigator globale.
export interface PlatformNavLike {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  standalone?: boolean;
}

export function isAppleMobileNav(n: PlatformNavLike | undefined): boolean {
  if (!n) return false;
  return /iPad|iPhone|iPod/.test(n.userAgent ?? '')
    || (n.platform === 'MacIntel' && (n.maxTouchPoints ?? 0) > 1);
}

export function isAppleMobile(): boolean {
  return typeof navigator !== 'undefined' && isAppleMobileNav(navigator as PlatformNavLike);
}

export function isHomeScreenAppNav(n: PlatformNavLike | undefined, standaloneMedia = false): boolean {
  return n?.standalone === true || standaloneMedia;
}

export function isHomeScreenApp(): boolean {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return false;
  const media = !!window.matchMedia?.('(display-mode: standalone)').matches
    || !!window.matchMedia?.('(display-mode: fullscreen)').matches;
  return isHomeScreenAppNav(navigator as PlatformNavLike, media);
}

// Safari su iPhone/iPad, non la web app installata: è l'unico contesto in cui
// ha senso mostrare le istruzioni "Condividi → Aggiungi a schermata Home".
export function isAppleMobileSafari(): boolean {
  return isAppleMobile() && !isHomeScreenApp();
}
