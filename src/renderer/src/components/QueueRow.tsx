import { useEffect, useRef } from 'react';
import { Reorder, useDragControls } from 'framer-motion';
import { GripVertical, Trash2, X } from 'lucide-react';
import { CoverImg } from './CoverImg';
import type { TrackRef } from '../../../shared/types';

// Riga trascinabile della coda — UNICA implementazione (Fase 2.2).
// Prima duplicata: QRow in QueuePanel e QueueRow in NowPlaying, con piccole
// differenze visive intenzionali preservate dalla variante:
//  - 'panel': pannello "In coda" del player (bordo accent, cover con ring,
//    rimozione con X, auto-scroll sul brano corrente solo al mount);
//  - 'nowPlaying': vista brano (righe arrotondate, rimozione con cestino,
//    auto-scroll gestito dal genitore via rowRef a ogni cambio brano).
// In entrambe il drag parte solo dal grip: il resto della riga resta
// cliccabile e lo scroll non confligge.
export default function QueueRow({ t, active, playing, onPlay, onRemove, onDragStart, rowRef, variant }: {
  t: TrackRef & { local?: boolean }; active: boolean; playing: boolean;
  onPlay: () => void; onRemove: () => void; onDragStart: () => void;
  rowRef?: React.Ref<HTMLLIElement>;
  variant: 'panel' | 'nowPlaying';
}) {
  const controls = useDragControls();
  const ownRef = useRef<HTMLLIElement>(null);
  // Variante panel: all'apertura il brano corrente è centrato — solo al
  // mount: se l'utente scorre mentre ascolta, la vista non lo "riaggancia".
  useEffect(() => {
    if (variant === 'panel' && active) ownRef.current?.scrollIntoView({ block: 'center' });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const panel = variant === 'panel';
  return (
    <Reorder.Item ref={panel ? ownRef : rowRef} value={t} dragListener={false} dragControls={controls} onDragStart={onDragStart}
      className={panel
        ? `group flex items-center gap-2.5 px-3 py-1.5 cursor-pointer hover:bg-panel2/70 transition-colors ${active ? 'bg-accent/10 border-l-2 border-accent' : 'border-l-2 border-transparent'}`
        : `group flex items-center gap-2.5 px-2 py-1.5 rounded-lg cursor-pointer hover:bg-panel2/70 ${active ? 'bg-accent/10' : ''}`}
      onClick={onPlay}>
      <button onPointerDown={(e) => { e.stopPropagation(); controls.start(e); }} onClick={(e) => e.stopPropagation()}
        aria-label={`Trascina ${t.title} per riordinare`} title="Trascina per riordinare"
        className={`opacity-0 group-hover:opacity-100 focus-visible:opacity-100 max-md:opacity-100 max-md:min-h-11 max-md:min-w-11 max-md:flex max-md:items-center max-md:justify-center text-dim hover:text-txt cursor-grab active:cursor-grabbing touch-none shrink-0${panel ? '' : ' -ml-1'}`}>
        <GripVertical size={13} />
      </button>
      <div className={panel
        ? 'w-8 h-8 rounded-md bg-panel2 overflow-hidden shrink-0 ring-1 ring-white/10'
        : 'w-9 h-9 rounded bg-panel2 overflow-hidden shrink-0'}>
        <CoverImg src={t.thumbnail} trackId={t.id} videoId={t.videoId} className="w-full h-full object-cover" />
      </div>
      {/* Titolo = bottone play (la riga intera resta cliccabile col mouse):
          senza, da tastiera la coda si poteva solo rimuovere, mai saltare. */}
      <button onClick={(e) => { e.stopPropagation(); onPlay(); }} aria-label={`Riproduci ${t.title} di ${t.artist}`}
        className="flex-1 min-w-0 text-left max-md:min-h-11">
        <span className={`block text-xs font-medium truncate ${active ? 'text-accent' : ''}`}>{t.title}</span>
        <span className="block text-[10px] text-dim truncate">{t.artist}</span>
      </button>
      {active && playing && <div className="eq"><i /><i /><i /></div>}
      {panel ? (
        <button onClick={(e) => { e.stopPropagation(); onRemove(); }}
          aria-label={`Togli ${t.title} dalla coda`} title="Togli dalla coda"
          className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 max-md:opacity-100 max-md:min-h-11 max-md:min-w-11 max-md:flex max-md:items-center max-md:justify-center text-dim hover:text-red-400 transition-opacity"><X size={13} /></button>
      ) : (
        <button onClick={(e) => { e.stopPropagation(); onRemove(); }}
          aria-label={`Rimuovi ${t.title} dalla coda`} title="Rimuovi dalla coda"
          className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 max-md:opacity-100 max-md:min-h-11 max-md:min-w-11 max-md:flex max-md:items-center max-md:justify-center text-dim hover:text-red-400 transition-opacity shrink-0">
          <Trash2 size={13} />
        </button>
      )}
    </Reorder.Item>
  );
}
