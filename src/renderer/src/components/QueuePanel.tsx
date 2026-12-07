import { useEffect, useRef, useState } from 'react';
import { X, GripVertical, ListX, ListPlus, Shuffle, Repeat, Repeat1, Radio, Waves } from 'lucide-react';
import { motion, Reorder, useDragControls } from 'framer-motion';
import { useApp } from '../store';
import { CoverImg } from './CoverImg';
import type { TrackRef } from '../../../shared/types';

// Pannello "In coda": lista dei brani in riproduzione, click per saltare, X per
// rimuovere, grip per il riordino drag&drop; in testa "salva come playlist" e
// "svuota" (stile Spotify: resta solo il brano in riproduzione).
export default function QueuePanel({ onClose }: { onClose: () => void }) {
  const { player, playAt, removeFromQueue, moveQueue, clearQueue, saveQueueAsPlaylist, toggleShuffle, cycleRepeat, toggleRadio, toggleCrossfade } = useApp();
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  // Il brano trascinato per IDENTITÀ, non per indice: dopo il primo moveQueue
  // gli indici della coda cambiano e un indice fissato al dragStart punta a un
  // brano diverso — oltre il primo spostamento il drag muoveva la riga sbagliata
  // o nulla, e al rilascio il brano "tornava indietro".
  const dragItem = useRef<(TrackRef & { local?: boolean }) | null>(null);

  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 12 }}
      transition={{ duration: 0.18 }}
      className="absolute bottom-24 right-4 w-80 max-h-96 bg-panel/95 backdrop-blur-xl border border-line/80 rounded-2xl shadow-2xl shadow-black/70 flex flex-col z-50 overflow-hidden
        max-md:fixed max-md:left-3 max-md:right-3 max-md:w-auto max-md:max-h-[70vh]">
      <div className="flex items-center justify-between px-4 py-3 border-b border-line/70">
        <span className="text-sm font-semibold tracking-tight">In coda · {player.queue.length}</span>
        <div className="flex items-center gap-1.5">
          {!!player.queue.length && (
            <>
              <button onClick={() => setSaving((v) => !v)} aria-label="Salva la coda come playlist" title="Salva come playlist"
                className={`p-1 rounded-md hover:bg-panel2 transition-colors hover:text-txt ${saving ? 'text-accent' : 'text-dim'}`}><ListPlus size={15} /></button>
              <button onClick={() => { clearQueue(); }} aria-label="Svuota la coda" title="Svuota la coda"
                className="p-1 rounded-md hover:bg-panel2 transition-colors text-dim hover:text-red-400"><ListX size={15} /></button>
            </>
          )}
          <button onClick={onClose} aria-label="Chiudi la coda" title="Chiudi" className="p-1 rounded-md hover:bg-panel2 transition-colors text-dim hover:text-txt"><X size={15} /></button>
        </div>
      </div>
      {/* Controlli di riproduzione anche da mobile: nella mini-bar non c'è
          spazio per tutto, ma restano a due tocchi insieme alla coda. */}
      <div className="flex items-center justify-around px-3 py-1.5 border-b border-line/70 bg-panel2/40">
        {([
          [toggleShuffle, 'Riproduzione casuale', player.shuffle, <Shuffle size={16} key="s" />],
          [cycleRepeat, player.repeat === 'one' ? 'Ripeti brano' : player.repeat === 'all' ? 'Ripeti tutto' : 'Ripetizione off', player.repeat !== 'off', player.repeat === 'one' ? <Repeat1 size={16} key="r1" /> : <Repeat size={16} key="r" />],
          [toggleRadio, player.radio ? 'Radio attiva' : 'Attiva la radio infinita', player.radio, <Radio size={16} key="ra" />],
          [toggleCrossfade, player.crossfade ? 'Dissolvenza attiva' : 'Attiva la dissolvenza', player.crossfade, <Waves size={16} key="w" />],
        ] as const).map(([fn, label, on, icon], k) => (
          <button key={k} onClick={fn as () => void} aria-label={label as string} title={label as string}
            className={`p-2 flex flex-col items-center gap-1 transition-colors ${on ? 'text-accent' : 'text-dim hover:text-txt'}`}>
            {icon}
            <span className={`w-1 h-1 rounded-full transition-opacity ${on ? 'bg-accent opacity-100' : 'opacity-0'}`} />
          </button>
        ))}
      </div>
      {saving && (
        <div className="px-3 py-2 border-b border-line flex items-center gap-2">
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)}
            onKeyDown={async (e) => {
              if (e.key === 'Enter') { setSaving(false); await saveQueueAsPlaylist(name || 'Coda salvata'); onClose(); }
              if (e.key === 'Escape') setSaving(false);
            }}
            placeholder="Nome della playlist…"
            className="flex-1 min-w-0 bg-panel2 border border-line rounded px-2 py-1 text-xs outline-none focus:border-accent" />
          <button onClick={async () => { setSaving(false); await saveQueueAsPlaylist(name || 'Coda salvata'); onClose(); }}
            className="text-xs text-accent hover:underline shrink-0">Salva</button>
        </div>
      )}
      <div className="overflow-y-auto flex-1 py-1">
        <Reorder.Group axis="y" values={player.queue}
          onReorder={(ord: (TrackRef & { local?: boolean })[]) => {
            const item = dragItem.current;
            if (!item) return;
            const to = ord.indexOf(item);
            const from = player.queue.indexOf(item);
            if (to >= 0 && from >= 0 && from !== to) moveQueue(from, to);
          }}
          className="list-none">
          {player.queue.map((t, i) => (
            <QRow key={`${t.videoId}-${i}`} t={t} i={i}
              active={i === player.queueIndex} playing={player.playing}
              onPlay={() => playAt(i)} onRemove={() => removeFromQueue(i)}
              onDragStart={() => { dragItem.current = t; }} />
          ))}
        </Reorder.Group>
        {player.queue.length === 0 && <div className="px-4 py-6 text-xs text-dim text-center">Coda vuota — riproduci un brano.</div>}
      </div>
    </motion.div>
  );
}

function QRow({ t, i: _i, active, playing, onPlay, onRemove, onDragStart }: {
  t: TrackRef & { local?: boolean }; i: number; active: boolean; playing: boolean;
  onPlay: () => void; onRemove: () => void; onDragStart: () => void;
}) {
  const controls = useDragControls();
  const rowRef = useRef<HTMLLIElement>(null);
  // All'apertura il brano corrente è centrato — solo al mount: se l'utente
  // scorre mentre ascolta, la vista non lo "riaggancia" a ogni cambio.
  useEffect(() => { if (active) rowRef.current?.scrollIntoView({ block: 'center' }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Reorder.Item ref={rowRef} value={t} dragListener={false} dragControls={controls} onDragStart={onDragStart}
      className={`group flex items-center gap-2.5 px-3 py-1.5 cursor-pointer hover:bg-panel2/70 transition-colors ${active ? 'bg-accent/10 border-l-2 border-accent' : 'border-l-2 border-transparent'}`}
      onClick={onPlay}>
      <button onPointerDown={(e) => { e.stopPropagation(); controls.start(e); }} onClick={(e) => e.stopPropagation()}
        aria-label={`Trascina ${t.title}`} title="Trascina per riordinare"
        className="opacity-0 group-hover:opacity-100 max-md:opacity-100 text-dim hover:text-txt cursor-grab active:cursor-grabbing touch-none shrink-0">
        <GripVertical size={13} />
      </button>
      <div className="w-8 h-8 rounded-md bg-panel2 overflow-hidden shrink-0 ring-1 ring-white/10">
        <CoverImg src={t.thumbnail} trackId={t.id} videoId={t.videoId} className="w-full h-full object-cover" />
      </div>
      <div className="flex-1 min-w-0">
        <div className={`text-xs font-medium truncate ${active ? 'text-accent' : ''}`}>{t.title}</div>
        <div className="text-[10px] text-dim truncate">{t.artist}</div>
      </div>
      {active && playing && <div className="eq"><i /><i /><i /></div>}
      <button onClick={(e) => { e.stopPropagation(); onRemove(); }}
        aria-label={`Togli ${t.title} dalla coda`} title="Togli dalla coda"
        className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 max-md:opacity-100 text-dim hover:text-red-400 transition-opacity"><X size={13} /></button>
    </Reorder.Item>
  );
}
