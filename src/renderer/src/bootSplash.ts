import {
  INTRO_FALLBACK_MS,
  INTRO_POSTER_SRC,
  INTRO_READY_TIMEOUT_MS,
  introOrientationForViewport,
  introShowcaseEnabled,
  introVideoSrcForOrientation,
  shouldRevealIntro,
  shouldShowIntroShowcase,
  type IntroOrientation,
} from './introShowcase';
import showcaseVideoUrl from '../../../resources/showcase/oplay-showcase.mp4?url';
import showcaseVerticalVideoUrl from '../../../resources/showcase/oplay-showcase-verticale.mp4?url';

// Boot splash + intro showcase telefono/web. Il video È la schermata di
// caricamento iniziale: l'app si prepara SOTTO (pairing, discovery, sync,
// Home) e il reveal avviene solo quando l'app è davvero funzionante
// (markAppReady: Home renderizzata + stato essenziale noto, o pairing
// mostrato) E il video è completato o saltato esplicitamente. Se il
// caricamento dura più del video, il video riparte in loop con stato
// "Caricamento…"; skip anticipato non rivela una Home a metà. Tetto
// anti-blocco INTRO_READY_TIMEOUT_MS: oltre si rivela lo stato reale.
let appReady = false;
let introActive = false;
let introStarted = false;
let bootFailed = false;
let onAppReady: (() => void) | null = null;

export function setBootStage(label: string): void {
  const status = document.getElementById('boot-status');
  if (status) status.textContent = label;
}

function hideBootSplash(): void {
  const splash = document.getElementById('splash');
  if (!splash || splash.classList.contains('out')) return;
  splash.setAttribute('aria-hidden', 'true');
  splash.classList.add('out');
  setTimeout(() => splash.remove(), 320);
}

// Segnale "app funzionante": lo chiama App a Home renderizzata + essenziali
// settled (o main.tsx per la schermata di pairing, che è lo stato onesto
// quando manca il collegamento). Desktop: il flag su window lo legge il
// main Electron per tenere lo splash nativo finché il renderer è pronto.
export function markAppReady(): void {
  appReady = true;
  if (typeof window !== 'undefined') (window as unknown as { __oplayAppReady?: boolean }).__oplayAppReady = true;
  if (bootFailed) return;
  if (introActive) { onAppReady?.(); return; }
  hideBootSplash();
}
// Compatibilità nome storico.
export const dismissSplash = markAppReady;

export function failBoot(): void {
  bootFailed = true;
  // Un errore di boot non deve restare nascosto dietro il video.
  onAppReady?.();
  const splash = document.getElementById('splash');
  if (!splash) return;
  splash.classList.remove('out');
  splash.dataset.state = 'error';
  setBootStage('Non riesco ad aprire l’app. Riprova a caricare.');
}

// Avvia l'intro video a OGNI avvio remoto (Android/web/iPhone). Sul desktop
// è un no-op: lì l'intro è la finestra splash Electron, una sola per avvio.
export function startIntroShowcase(): void {
  if (introStarted || typeof document === 'undefined') return;
  introStarted = true;
  const reducedMotion = typeof matchMedia !== 'undefined'
    && matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!shouldShowIntroShowcase({
    platform: window.masterhype ? 'desktop' : 'remote',
    enabled: introShowcaseEnabled(),
    reducedMotion,
  })) return;

  introActive = true;
  const overlay = document.createElement('div');
  overlay.id = 'intro-showcase';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-label', 'Presentazione OPLAY');

  const poster = document.createElement('img');
  poster.className = 'intro-poster';
  poster.src = INTRO_POSTER_SRC;
  poster.alt = '';
  poster.setAttribute('aria-hidden', 'true');

  const videoSources = { portrait: showcaseVerticalVideoUrl, landscape: showcaseVideoUrl };
  let orientation: IntroOrientation = introOrientationForViewport(innerWidth, innerHeight);
  overlay.dataset.orientation = orientation;

  const video = document.createElement('video');
  video.className = 'intro-video';
  video.src = introVideoSrcForOrientation(orientation, videoSources);
  // Niente video.poster: il browser lo stirerebbe a tutto il box video
  // (logo enorme); il poster è l'img centrata sopra, stessa misura del boot.
  video.autoplay = true;
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.disablePictureInPicture = true;
  video.setAttribute('aria-hidden', 'true');
  video.setAttribute('tabindex', '-1');
  // iOS Safari storico: senza l'attributo webkit-playsinline il video
  // muted inline può comunque andare fullscreen nativo.
  video.setAttribute('webkit-playsinline', '');

  const skip = document.createElement('button');
  skip.type = 'button';
  skip.className = 'intro-skip';
  skip.textContent = 'Salta';
  skip.setAttribute('aria-label', 'Salta la presentazione');

  const status = document.createElement('div');
  status.className = 'intro-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  overlay.append(poster, video, status, skip);
  document.body.appendChild(overlay);

  let finished = false;
  let videoDone = false;
  let skipRequested = false;
  let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
  const timeout = setTimeout(() => {
    if (shouldRevealIntro({ appReady, videoDone, skipRequested, timedOut: true })) finish();
  }, INTRO_READY_TIMEOUT_MS);

  function cleanup(): void {
    clearTimeout(timeout);
    if (fallbackTimer) clearTimeout(fallbackTimer);
    removeEventListener('keydown', onKey);
    removeEventListener('resize', onResize);
    removeEventListener('orientationchange', onResize);
    video.removeEventListener('ended', onEnded);
    video.removeEventListener('error', onError, true);
  }
  function finish(): void {
    if (finished) return;
    finished = true;
    introActive = false;
    onAppReady = null;
    cleanup();
    try { video.pause(); } catch { /* già fermo */ }
    overlay.classList.add('out');
    setTimeout(() => overlay.remove(), 320);
    if (!bootFailed) hideBootSplash();
  }
  function maybeFinish(): void {
    if (shouldRevealIntro({ appReady, videoDone, skipRequested })) finish();
  }
  function holdAsLoading(): void {
    // Video finito/saltato ma app non pronta: l'overlay resta loading
    // screen, stato esplicito, nessun salto alla vecchia schermata.
    overlay.classList.add('loading');
    status.textContent = 'Caricamento…';
    skip.textContent = 'Caricamento…';
    skip.setAttribute('aria-label', 'Caricamento in corso');
  }
  function fallback(): void {
    if (finished || fallbackTimer) return;
    // Video inutilizzabile: poster logo come loading screen finché
    // l'app è pronta (minimo un attimo, poi gate normale).
    video.remove();
    overlay.classList.add('fallback');
    videoDone = true;
    holdAsLoading();
    fallbackTimer = setTimeout(maybeFinish, INTRO_FALLBACK_MS);
    maybeFinish();
  }
  const onEnded = () => {
    videoDone = true;
    if (appReady || skipRequested) { maybeFinish(); return; }
    // Caricamento più lungo del video: loop coerente, stato chiaro.
    holdAsLoading();
    video.currentTime = 0;
    video.play().catch(fallback);
  };
  const onError = () => fallback();
  const requestSkip = () => {
    skipRequested = true;
    if (appReady) { maybeFinish(); return; }
    holdAsLoading();
  };
  const onKey = () => requestSkip();
  // Rotazione durante l'intro: cambia sorgente 9:16 <-> 16:9 riprendendo
  // dallo stesso istante, senza riavviare la presentazione da zero.
  const onResize = () => {
    const next = introOrientationForViewport(innerWidth, innerHeight);
    if (finished || next === orientation) return;
    orientation = next;
    overlay.dataset.orientation = next;
    // Nuova sorgente = nuovo caricamento: torna al poster finche il
    // video non riparte, niente poster di default WebView in mezzo.
    overlay.classList.remove('playing');
    const resumeAt = video.currentTime;
    const wasPlaying = !video.paused && !video.ended;
    video.src = introVideoSrcForOrientation(next, videoSources);
    video.addEventListener('loadedmetadata', () => {
      try {
        if (Number.isFinite(video.duration) && resumeAt > 0) {
          video.currentTime = Math.min(resumeAt, Math.max(0, video.duration - 0.05));
        }
      } catch { /* seek negato: prosegue dall'inizio del nuovo formato */ }
      if (wasPlaying) video.play().catch(fallback);
    }, { once: true });
    video.load();
  };
  onAppReady = () => { if (bootFailed) finish(); else maybeFinish(); };

  video.addEventListener('playing', () => overlay.classList.add('playing'));
  video.addEventListener('ended', onEnded);
  video.addEventListener('error', onError, true);
  overlay.addEventListener('pointerdown', () => requestSkip());
  addEventListener('keydown', onKey);
  addEventListener('resize', onResize);
  addEventListener('orientationchange', onResize);
  // Autoplay muto inline: consentito su Android WebView (Capacitor spegne
  // mediaPlaybackRequiresUserGesture) e iOS (muted + playsInline). Se un
  // browser lo nega lo stesso, fallback logo invece di schermo nero.
  video.play().catch(fallback);
}
