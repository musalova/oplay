// Intro showcase a ogni avvio su telefono/web (Android Capacitor, iPhone/
// iPad e browser): stessa presentazione del desktop, ma dentro il renderer
// perché lì non esiste una finestra splash separata. Sul desktop NON gira:
// lo splash nativo Electron (src/main/splash.ts) è l'unica intro, mai due
// sovrapposte. L'opt-out è del dispositivo (localStorage), come aspetto e
// volume: spegnerla sul telefono non tocca il PC e viceversa.
export const INTRO_PREF_KEY = 'mh-startup-showcase';
// I video sono importati ?url da bootSplash: Vite li emette hashati in
// assets/ dalle sorgenti uniche resources/showcase/oplay-showcase*.mp4
// (16:9 landscape/desktop, 9:16 portrait telefono).
export const INTRO_POSTER_SRC = './logo-trasparente.png';
// Il video dura 10s: tetto di sicurezza oltre la durata, come il desktop.
export const INTRO_TIMEOUT_MS = 12_000;
// Se il video non parte (codec/autoplay negato/asset assente) resta il logo
// statico del boot splash per un attimo, poi l'app si rivela comunque.
export const INTRO_FALLBACK_MS = 1_600;

export type IntroPlatform = 'desktop' | 'remote';
export type IntroOrientation = 'portrait' | 'landscape';

// Portrait (telefono verticale) = video 9:16 fullscreen; landscape = 16:9.
// Quadrato o dimensioni ignote: landscape, come il desktop.
export function introOrientationForViewport(width: number, height: number): IntroOrientation {
  return height > width && width > 0 ? 'portrait' : 'landscape';
}

export function introVideoSrcForOrientation(
  orientation: IntroOrientation,
  sources: { portrait: string; landscape: string },
): string {
  return orientation === 'portrait' ? sources.portrait : sources.landscape;
}

export function shouldShowIntroShowcase(input: {
  platform: IntroPlatform;
  enabled: boolean | undefined;
  reducedMotion: boolean;
}): boolean {
  // Movimento ridotto: niente video, resta il boot splash statico con logo.
  return input.platform === 'remote' && input.enabled !== false && !input.reducedMotion;
}

export function introShowcaseEnabled(
  storage: Pick<Storage, 'getItem'> | undefined =
    typeof localStorage === 'undefined' ? undefined : localStorage,
): boolean {
  try {
    return storage?.getItem(INTRO_PREF_KEY) !== '0';
  } catch {
    return true; // storage negato: default on, come il desktop
  }
}

export function setIntroShowcaseEnabled(
  enabled: boolean,
  storage: Pick<Storage, 'setItem'> | undefined =
    typeof localStorage === 'undefined' ? undefined : localStorage,
): void {
  try {
    storage?.setItem(INTRO_PREF_KEY, enabled ? '1' : '0');
  } catch { /* storage negato: la scelta vale per la sessione */ }
}
