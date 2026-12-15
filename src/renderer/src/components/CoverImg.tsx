import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Disc3 } from 'lucide-react';
import { useApp } from '../store';
import { phoneCoverUrl, phoneVidId } from '../phoneLocal';
import { buildChain, YT_PLACEHOLDER_W, YT_PLACEHOLDER_H } from '../coverChain';

// Copertina con fallback a catena: mai l'icona "immagine rotta" del browser.
//   1. cover salvata sul telefono (IndexedDB) — funziona anche a PC spento
//      e senza rete, batte sempre l'URL remota;
//   2. con large=true, escalation ad alta risoluzione (maxresdefault /
//      googleusercontent w1080) prima della src com'è;
//   3. src com'è (media:// sul desktop, /media/… o ytimg su remoto);
//   4. varianti i.ytimg.com a risoluzione più bassa (o ricostruite dal
//      videoId — utile anche quando src è un /media/cover morto);
//   5. icona di ripiego (disc), o null se `icon={null}`.
// YouTube serve un 200 col placeholder grigio 120×90 per le qualità mancanti:
// le dimensioni naturali lo tradiscono → si avanza nella catena come un errore.
function isYtPlaceholder(img: HTMLImageElement): boolean {
  return /i\.ytimg\.com\//.test(img.src)
    && img.naturalWidth === YT_PLACEHOLDER_W && img.naturalHeight === YT_PLACEHOLDER_H;
}

export function CoverImg({ src, trackId, videoId, alt = '', className = '', icon, eager, large }: {
  src?: string | null;
  trackId?: number | null;   // id libreria o sintetico: cover telefono se presente
  videoId?: string;          // alimenta la catena di fallback i.ytimg.com
  alt?: string;
  className?: string;
  icon?: ReactNode | null;   // fallback finale (default: Disc3); null = niente
  eager?: boolean;           // copertina "hero": niente lazy loading
  large?: boolean;           // superficie grande: escalation maxres/w1080
}) {
  const pid = trackId ?? (videoId ? phoneVidId(videoId) : null);
  const onPhone = useApp((s) => (pid != null && s.phoneIds.has(pid)));
  const [phoneCover, setPhoneCover] = useState<string | null>(null);
  useEffect(() => {
    if (!onPhone || pid == null) { setPhoneCover(null); return; }
    let live = true;
    void phoneCoverUrl(pid).then((u) => { if (live) setPhoneCover(u); });
    return () => { live = false; };
  }, [onPhone, pid]);

  const [step, setStep] = useState(0);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => { setStep(0); setLoaded(false); }, [src, videoId, phoneCover, large]);
  const imgRef = useRef<HTMLImageElement>(null);

  const chain = buildChain(src, videoId, { large, phoneCover });
  const cur = chain[step];
  const advance = () => setStep((s) => s + 1);
  // Cache-hit: onLoad NON parte per un'immagine già completa al mount —
  // senza il check resterebbe opacity 0 per sempre. Anche il placeholder
  // può essere in cache: stesso controllo dimensionale.
  useEffect(() => {
    const img = imgRef.current;
    if (!cur || !img?.complete || img.naturalWidth === 0) return;
    if (isYtPlaceholder(img)) advance();
    else setLoaded(true);
  }, [cur]);
  if (!cur) {
    if (icon === null) return null;
    return (
      <div className="w-full h-full flex items-center justify-center relative overflow-hidden bg-gradient-to-br from-panel2 via-panel to-bg">
        <span className="absolute w-[74%] h-[74%] rounded-full border border-white/[0.06] pointer-events-none" />
        <span className="absolute w-[48%] h-[48%] rounded-full border border-white/[0.05] pointer-events-none" />
        <span className="relative z-10">{icon ?? <Disc3 size={18} className="text-accent/65" />}</span>
      </div>
    );
  }
  return (
    <div className="relative w-full h-full overflow-hidden">
      {!loaded && <div aria-hidden="true" className="skeleton absolute inset-0 bg-panel2" />}
      <img ref={imgRef} src={cur} alt={alt} loading={eager ? 'eager' : 'lazy'} decoding="async"
        className={className} onError={advance}
        onLoad={(e) => { if (isYtPlaceholder(e.currentTarget)) advance(); else setLoaded(true); }}
        style={{ opacity: loaded ? 1 : 0, transition: 'opacity .3s ease, transform .35s ease' }} />
    </div>
  );
}
