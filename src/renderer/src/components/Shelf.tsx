import { useRef, useState, useEffect } from 'react';
import { ChevronLeft, ChevronRight, Play, Pause, Loader2 } from 'lucide-react';
import { motion } from 'framer-motion';
import { useApp } from '../store';
import { CoverImg } from './CoverImg';
import { TrackMenuButton } from './TrackMenu';
import type { TrackRef, LibraryTrack } from '../../../shared/types';
import { formatDuration as fmtDur } from '../../../shared/format';

// Riga orizzontale stile Netflix: frecce ‹ › appaiono all'hover e scorrono la riga.
export function Shelf({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [canL, setCanL] = useState(false);
  const [canR, setCanR] = useState(true);

  const update = () => {
    const el = ref.current;
    if (!el) return;
    setCanL(el.scrollLeft > 8);
    setCanR(el.scrollLeft < el.scrollWidth - el.clientWidth - 8);
  };
  useEffect(() => {
    update();
    const el = ref.current;
    el?.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => { el?.removeEventListener('scroll', update); window.removeEventListener('resize', update); };
  }, [children]);

  const go = (dir: -1 | 1) => {
    const el = ref.current;
    if (el) el.scrollBy({ left: dir * Math.round(el.clientWidth * 0.85), behavior: document.documentElement.dataset.motion === 'off' || matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  };

  return (
    <div className="shelf-wrap">
      <div ref={ref} className="shelf">{children}</div>
      <button className="shelf-arrow left" disabled={!canL} onClick={() => go(-1)} aria-label="Scorri a sinistra">
        <ChevronLeft size={18} />
      </button>
      <button className="shelf-arrow right" disabled={!canR} onClick={() => go(1)} aria-label="Scorri a destra">
        <ChevronRight size={18} />
      </button>
    </div>
  );
}


// Poster di un brano: copertina quadrata, hover-zoom + velo con play, titolo sotto.
// `fill` = larghezza fluida (griglie responsive): la copertina riempie la cella
// invece di restare fissa a 160px come nelle shelf orizzontali.
export function TrackPoster({ t, queue, i = 0, rank, fill }: {
  t: TrackRef | LibraryTrack; queue?: (TrackRef | LibraryTrack)[]; i?: number; rank?: number; fill?: boolean;
}) {
  const play = useApp((s) => s.play);
  const isCurrent = useApp((s) => s.player.current?.videoId === t.videoId);
  const playing = useApp((s) => s.player.playing);
  const buffering = useApp((s) => s.buffering);
  const hi = t.thumbnail?.replace(/w\d+-h\d+/, 'w226-h226');

  return (
    <motion.div
      initial={{ opacity: 0, x: fill ? 0 : 14, y: fill ? 12 : 0 }} animate={{ opacity: 1, x: 0, y: 0 }}
      transition={{ duration: 0.3, delay: Math.min(i, 10) * 0.04, ease: 'easeOut' }}
      className={`poster text-left cursor-pointer group/poster ${fill ? 'w-full' : 'w-40'}`}
      title={`${t.artist} — ${t.title}`}>
      <div className="relative">
        {rank != null && (
          <span className="rank-badge absolute -left-1.5 -top-3 z-10 text-3xl select-none" style={{ WebkitTextStroke: '1.5px rgba(8,9,12,.85)' }}>
            {rank}
          </span>
        )}
        <div className={`poster-img bg-panel2 ${fill ? 'w-full aspect-square' : 'w-40 h-40'} ${isCurrent ? 'ring-2 ring-accent/70 shadow-[0_10px_28px_-10px_color-mix(in_srgb,var(--color-accent)_55%,transparent)]' : ''}`}>
          <CoverImg src={hi} trackId={(t as LibraryTrack).id} videoId={t.videoId} large className="w-full h-full object-cover"
            icon={<span className="text-3xl text-dim/40">♪</span>} />
        </div>
        {/* Il play è un bottone vero sopra la copertina (tastiera/screen
            reader); il ⋮ sta sopra di lui, fuori dal bottone. */}
        <button onClick={() => play(t, queue)} aria-label={`Riproduci ${t.title} di ${t.artist}`}
          className="absolute inset-0 rounded-[10px]">
          <span className={`poster-veil ${isCurrent && buffering ? 'opacity-100' : ''}`}>
            <span className="w-11 h-11 rounded-full bg-accent text-ink flex items-center justify-center shadow-xl transition-transform group-hover/poster:scale-105">
              {isCurrent && buffering ? <Loader2 size={18} className="animate-spin" />
                : isCurrent && playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" className="ml-0.5" />}
            </span>
          </span>
        </button>
        {t.durationS != null && t.durationS > 0 && (
          <span className="max-md:hidden opacity-0 group-hover/poster:opacity-100 transition-opacity absolute bottom-2 left-2 px-1.5 py-0.5 rounded bg-black/70 backdrop-blur text-[10px] font-medium text-white/90 tabular-nums pointer-events-none">
            {fmtDur(t.durationS)}
          </span>
        )}
        {isCurrent && playing && !buffering && (
          <div className="absolute top-2 right-2 bg-black/70 border border-accent/35 rounded-full p-1.5 backdrop-blur">
            <div className="eq"><i /><i /><i /></div>
          </div>
        )}
        {/* Menu ⋮ stile Spotify: la vista griglia aveva solo il play — like, CD,
            coda e playlist erano raggiungibili solo tornando alla vista elenco */}
        <div className="absolute top-1.5 left-1.5 z-10 opacity-0 group-hover/poster:opacity-100 group-focus-within/poster:opacity-100 max-md:opacity-100 transition-opacity"
          onClick={(e) => e.stopPropagation()}>
          <TrackMenuButton t={t}
            btnClassName="w-7 h-7 max-md:w-11 max-md:h-11 rounded-full bg-black/70 backdrop-blur border border-white/10 text-white/85 hover:text-white flex items-center justify-center shadow-lg" />
        </div>
      </div>
      <div className="mt-2.5 px-0.5 cursor-pointer" onClick={() => play(t, queue)}>
        <div className={`text-[13px] font-semibold truncate ${isCurrent ? 'text-accent' : ''}`}>{t.title}</div>
        <div className="text-[11px] text-dim truncate mt-0.5">{t.artist}</div>
      </div>
    </motion.div>
  );
}
