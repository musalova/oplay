// Decisione pura splash showcase desktop: separata da Electron per testarla.
// Il video è presentazione, mai un cancello: setting off, asset mancante o
// avvio non principale devono aprire subito la finestra vera.
export const SPLASH_TIMEOUT_MS = 12_000;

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
