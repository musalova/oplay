// Decisione pura splash showcase desktop: separata da Electron per testarla.
// Il video È la schermata di caricamento iniziale: resta finché il
// renderer segnala app funzionante (Home renderizzata + essenziali noti,
// flag __oplayAppReady) E il video è finito/saltato. Setting off o asset
// mancante aprono subito la finestra vera (opt-out dichiarato).
export const SPLASH_TIMEOUT_MS = 12_000;
// Tetto anti-blocco se il renderer non segnala mai ready: rivela comunque.
export const SPLASH_READY_TIMEOUT_MS = 30_000;

export function shouldRevealSplash(input: {
  finishReason: 'done' | 'skip' | 'fallback' | null;
  appReady: boolean;
  timedOut?: boolean;
}): boolean {
  return !!input.timedOut || (input.appReady && input.finishReason !== null);
}

export function shouldShowStartupShowcase(input: {
  enabled: boolean | undefined;
  assetExists: boolean;
  isMainDesktopLaunch: boolean;
}): boolean {
  return input.enabled !== false && input.assetExists && input.isMainDesktopLaunch;
}

export function splashFinishReason(hash: string): 'done' | 'skip' | 'fallback' | null {
  if (hash === '#done') return 'done';
  if (hash === '#skip') return 'skip';
  if (hash === '#fallback') return 'fallback';
  return null;
}

// La pagina splash segnala #ready solo a layout finale e primo frame video
// caricati: il main mostra la finestra (già a dimensione piena) solo dopo,
// niente video che parte in un quarto di rettangolo e poi si ridimensiona.
export function isSplashReady(hash: string): boolean {
  return hash === '#ready';
}
