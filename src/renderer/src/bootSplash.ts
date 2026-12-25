import {
  INTRO_FALLBACK_MS,
  INTRO_POSTER_SRC,
  INTRO_TIMEOUT_MS,
  introOrientationForViewport,
  introShowcaseEnabled,
  introVideoSrcForOrientation,
  shouldShowIntroShowcase,
  type IntroOrientation,
} from './introShowcase';
import showcaseVideoUrl from '../../../resources/showcase/oplay-showcase.mp4?url';
import showcaseVerticalVideoUrl from '../../../resources/showcase/oplay-showcase-verticale.mp4?url';

// Boot splash + intro showcase telefono/web. Coordinamento: l'app si
// prepara SOTTO l'intro (pairing, discovery, sync preferenze non aspettano
// il video); il boot splash statico si rivela solo quando ENTRAMBI sono
// pronti — primo commit React (dismissSplash) e fine/skip dell'intro.
// Se l'intro finisce prima, resta il logo statico finché l'app è pronta;
// se l'app è pronta prima, resta il video finché finisce o viene saltato.
let appReady = false;
let introActive = false;
let introStarted = false;
let bootFailed = false;
let finishIntro: (() => void) | null = null;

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

export function dismissSplash(): void {
  appReady = true;
  if (introActive || bootFailed) return; // rivela finishIntro / failBoot
  hideBootSplash();
}

export function failBoot(): void {
  bootFailed = true;
  // Un errore di boot non deve restare nascosto dietro il video.
  finishIntro?.();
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
  video.poster = INTRO_POSTER_SRC;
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

  overlay.append(poster, video, skip);
  document.body.appendChild(overlay);

  let finished = false;
  let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
  const timeout = setTimeout(() => finish(), INTRO_TIMEOUT_MS);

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
    finishIntro = null;
    cleanup();
    try { video.pause(); } catch { /* già fermo */ }
    overlay.classList.add('out');
    setTimeout(() => overlay.remove(), 320);
    if (appReady && !bootFailed) hideBootSplash();
  }
  function fallback(): void {
    if (finished || fallbackTimer) return;
    // Video inutilizzabile: logo statico un attimo, poi avanti comunque.
    video.remove();
    overlay.classList.add('fallback');
    fallbackTimer = setTimeout(finish, INTRO_FALLBACK_MS);
  }
  const onEnded = () => finish();
  const onError = () => fallback();
  const onKey = () => finish();
  // Rotazione durante l'intro: cambia sorgente 9:16 <-> 16:9 riprendendo
  // dallo stesso istante, senza riavviare la presentazione da zero.
  const onResize = () => {
    const next = introOrientationForViewport(innerWidth, innerHeight);
    if (finished || next === orientation) return;
    orientation = next;
    overlay.dataset.orientation = next;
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
  finishIntro = finish;

  video.addEventListener('playing', () => overlay.classList.add('playing'));
  video.addEventListener('ended', onEnded);
  video.addEventListener('error', onError, true);
  overlay.addEventListener('pointerdown', () => finish());
  addEventListener('keydown', onKey);
  addEventListener('resize', onResize);
  addEventListener('orientationchange', onResize);
  // Autoplay muto inline: consentito su Android WebView (Capacitor spegne
  // mediaPlaybackRequiresUserGesture) e iOS (muted + playsInline). Se un
  // browser lo nega lo stesso, fallback logo invece di schermo nero.
  video.play().catch(fallback);
}
