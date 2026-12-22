import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { ArrowLeft, ArrowRight, Clock, Music2, SkipForward, Heart, Flame, BarChart3, Share2, Play, Sparkles } from 'lucide-react';
import { api } from '../api';
import { useApp } from '../store';
import { CoverImg } from './CoverImg';
import { SectionTitle, Empty, LoadingState } from './common';
import { pushBack } from '../backStack';
import { renderWrappedCard, wrappedFileName, canvasToBase64 } from '../wrappedCard';
import YearReview from './YearReview';
import { saveBinaryFile } from '../files';
import type { ListenStats, TrackRef } from '../../../shared/types';

const PERIODS: { days: number; label: string }[] = [
  { days: 7, label: '7 giorni' },
  { days: 30, label: '30 giorni' },
  { days: 90, label: '90 giorni' },
  { days: 365, label: '1 anno' },
  { days: 0, label: 'Da sempre' },
];

const fmtMin = (m: number): string =>
  m >= 600 ? `${Math.floor(m / 60)}h ${Math.round(m % 60)}m` : `${Math.round(m)} min`;

// Vista "le tue statistiche": lo storico degli ascolti veri (complete/partial)
// aggregato sul PC per finestra — stile Spotify Wrapped ma sempre disponibile.
// A PC spento si aggrega il log locale del telefono fuso con l'ultima snapshot
// del PC (stats.partial): la UI lo dichiara, niente numeri muti né doppi conteggi.
export default function StatsView({ onClose }: { onClose: () => void }) {
  const play = useApp((s) => s.play);
  const [days, setDays] = useState(30);
  const [showYear, setShowYear] = useState(false);
  // L'anno "da raccontare": a gennaio è quello appena finito, poi il corrente.
  const reviewYear = (() => { const n = new Date(); return n.getMonth() === 0 ? n.getFullYear() - 1 : n.getFullYear(); })();
  const [stats, setStats] = useState<ListenStats>();
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let dead = false;
    setLoading(true);
    setFailed(false);
    void api().library.listenStats(days)
      .then((s) => { if (!dead) { setStats(s); setLoading(false); } })
      .catch(() => { if (!dead) { setFailed(true); setLoading(false); } });
    return () => { dead = true; };
  }, [days]);

  // Tasto indietro Android: chiude la vista come il bottone ←
  useEffect(() => pushBack(() => { onClose(); return true; }), [onClose]);

  const [sharing, setSharing] = useState(false);
  const toast = useApp((s) => s.toast);
  const shareCard = async () => {
    if (!stats || sharing) return;
    setSharing(true);
    try {
      const saved = await saveBinaryFile(wrappedFileName(stats), canvasToBase64(renderWrappedCard(stats)), 'image/png');
      if (saved) toast(`Card salvata in ${saved} — pronta da condividere`, 'ok');
    } catch { toast('Impossibile creare la card', 'err'); }
    finally { setSharing(false); }
  };

  const maxArtist = stats?.topArtists[0]?.count ?? 1;
  const maxHour = Math.max(1, ...(stats?.hourHist ?? [1]));
  const queue: TrackRef[] = (stats?.topTracks ?? [])
    .filter((t) => t.videoId)
    .map((t) => ({ videoId: t.videoId!, title: t.title, artist: t.artist, thumbnail: t.thumbnail, source: 'library' as const }));

  return (
    <motion.div initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
      className="fixed inset-x-0 top-[var(--banner-h,0px)] bottom-20 max-md:bottom-[calc(4rem+var(--mobile-nav-height))] z-50 bg-bg overflow-y-auto">
      <div className="p-4 md:p-8 max-w-4xl mx-auto pb-24">
        <div className="sticky top-0 z-30 -mx-4 md:-mx-8 px-4 md:px-8 py-2.5 mb-2 bg-bg/85 backdrop-blur-lg flex items-center justify-between border-b border-line/40">
          <button onClick={onClose} className="flex items-center gap-1.5 text-xs font-medium text-dim hover:text-txt transition-colors px-2 py-1.5 -ml-2 rounded-lg hover:bg-panel2/60">
            <ArrowLeft size={14} /> Indietro
          </button>
          {stats && stats.plays > 0 && (
            <button onClick={() => void shareCard()} disabled={sharing}
              className="flex items-center gap-1.5 text-xs font-semibold px-3.5 py-1.5 rounded-full bg-panel2/90 border border-line/80 text-dim hover:text-txt hover:border-accent/40 disabled:opacity-50 transition-colors">
              <Share2 size={13} /> {sharing ? 'Creo la card…' : 'Condividi il riepilogo'}
            </button>
          )}
        </div>
        <div className="flex items-end justify-between flex-wrap gap-3 mb-6 mt-2">
          <div>
            <h1 className="text-2xl md:text-3xl font-black tracking-tight">
              <span className="bg-gradient-to-r from-accent to-accent2 bg-clip-text text-transparent">Le tue statistiche</span>
            </h1>
            <p className="text-dim mt-1.5 text-sm max-w-md leading-relaxed">
              {stats?.partial
                ? "PC non raggiungibile — conteggi da questo telefono e dall'ultima copia del PC, storia completa al prossimo contatto."
                : stats?.sinceTs
                ? `Con te dal ${new Date(stats.sinceTs).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' })} — solo ascolti veri, non avvii.`
                : 'Quello che ascolti davvero, non solo quello che avvii.'}
            </p>
          </div>
          <div className="flex gap-1.5 flex-wrap justify-center bg-panel/70 border border-line/70 rounded-full p-1">
            {PERIODS.map((p) => (
              <button key={p.days} onClick={() => setDays(p.days)}
                className={`px-2.5 md:px-3 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-colors
                  ${days === p.days ? 'bg-accent text-ink shadow-md' : 'text-dim hover:text-txt'}`}>
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {/* L'anno in musica — raggiungibile tutto l'anno, non solo in stagione */}
        <button onClick={() => setShowYear(true)}
          className="w-full mb-6 flex items-center gap-3 text-left rounded-2xl px-4 py-3 bg-gradient-to-r from-accent/12 via-panel/70 to-pink-500/8 border border-accent/25 hover:border-accent/50 transition-colors">
          <Sparkles size={15} className="text-accent shrink-0" />
          <span className="flex-1 text-sm text-dim"><span className="font-semibold text-txt">Il tuo {reviewYear} in musica</span> — la storia dell'anno in numeri</span>
          <ArrowRight size={14} className="text-dim shrink-0" />
        </button>

        {loading ? <LoadingState label="Conto i tuoi ascolti…" n={5} />
          : failed || !stats ? (
            <Empty icon={<BarChart3 size={30} />} title="Statistiche non disponibili"
              sub="Lo storico degli ascolti vive sul PC — torna quando è raggiungibile." />
          ) : stats.plays === 0 ? (
            <Empty icon={<Music2 size={30} />} title="Nessun ascolto nel periodo"
              sub="Ascolta qualcosa e torna qui: trovi artisti, brani e orari dei tuoi ascolti." />
          ) : (
            <div className="space-y-8">
              {/* Totali — con confronto rispetto al periodo precedente */}

              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {(() => {
                  const delta = (cur: number, prev?: number): string | null => {
                    if (prev == null || days === 0) return null;
                    if (!prev) return cur ? '+∞' : null;
                    const d = Math.round(((cur - prev) / prev) * 100);
                    return d === 0 ? '=' : `${d > 0 ? '+' : ''}${d}%`;
                  };
                  return [
                    { icon: Clock, label: 'minuti ascoltati', value: fmtMin(stats.minutes), d: delta(stats.minutes, stats.prevMinutes) },
                    { icon: Music2, label: 'brani riprodotti', value: stats.plays, d: delta(stats.plays, stats.prevPlays) },
                    { icon: SkipForward, label: 'saltati', value: stats.skips, d: null },
                    { icon: Heart, label: 'preferiti nuovi', value: stats.likes, d: null },
                  ].map(({ icon: Icon, label, value, d }, k) => (
                    <motion.div key={label} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: k * 0.05, duration: 0.3 }}
                      className="bg-panel/85 border border-line/80 rounded-2xl p-3 md:p-4 card-hover">
                      <div className="w-8 h-8 rounded-lg bg-accent/12 border border-accent/20 flex items-center justify-center mb-2.5">
                        <Icon size={15} className="text-accent" />
                      </div>
                      {/* flex-wrap: se valore+badge non ci stanno nella card
                          (telefono stretto, valori grandi tipo "170h 17m")
                          il badge va a capo invece di sbordare dal bordo */}
                      <div className="text-lg md:text-xl font-black tabular-nums tracking-tight flex flex-wrap items-baseline gap-x-1.5">
                        {value}
                        {d && <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${d.startsWith('-') ? 'text-red-400/90 bg-red-400/10' : d === '=' ? 'text-dim bg-panel2' : 'text-emerald-400 bg-emerald-400/10'}`}
                          title="Rispetto al periodo precedente">{d}</span>}
                      </div>
                      <div className="text-[11px] text-dim mt-1">{label}</div>
                    </motion.div>
                  ));
                })()}
              </div>

              {/* Ritmo della giornata */}
              {stats.hourHist.some((m) => m > 0) && (
                <section>
                  <SectionTitle title="Quando ascolti" sub="Minuti per ora del giorno" />
                  <div className="bg-panel/85 border border-line/80 rounded-2xl p-4 md:p-5">
                    <div className="flex items-end gap-[3px] h-28">
                      {stats.hourHist.map((m, h) => (
                        <div key={h} className="flex-1 flex flex-col items-center justify-end h-full group/hh" title={`${h}:00 — ${m} min`}>
                          <div className={`w-full rounded-t-md transition-all ${m > 0 ? 'bg-gradient-to-t from-accent/80 to-accent2 group-hover/hh:brightness-125' : 'bg-panel2/70'}`}
                            style={{
                              height: `${Math.max(m > 0 ? 6 : 2, (m / maxHour) * 100)}%`,
                              opacity: m > 0 ? 0.45 + 0.55 * (m / maxHour) : 1,
                            }} />
                        </div>
                      ))}
                    </div>
                    <div className="flex justify-between text-[9px] text-dim mt-2 px-0.5 tabular-nums">
                      <span>0</span><span>6</span><span>12</span><span>18</span><span>23</span>
                    </div>
                  </div>
                </section>
              )}

              {/* grid-cols-1 ESPLICITA: senza, su mobile la colonna implicita
                  si dimensiona al max-content del contenuto (i titoli truncate
                  valgono il testo intero in nowrap) e la sezione esce dallo
                  schermo di ~100px su telefono — minmax(0,1fr) vincola la
                  colonna al viewport e lascia lavorare truncate/min-w-0 */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-8 md:gap-5 items-start">
              {/* Top artisti */}
              {stats.topArtists.length > 0 && (
                <section>
                  <SectionTitle title="I tuoi artisti" sub="Per ascolti completati nel periodo" />
                  <div className="bg-panel/85 border border-line/80 rounded-2xl divide-y divide-line/40 overflow-hidden">
                    {stats.topArtists.map((a, i) => (
                      <div key={a.artist} className="flex items-center gap-3 px-4 py-3 hover:bg-panel2/40 transition-colors">
                        <span className={`w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-black tabular-nums shrink-0
                          ${i === 0 ? 'bg-gradient-to-br from-accent to-accent2 text-ink' : i < 3 ? 'bg-accent/15 text-accent' : 'text-dim'}`}>{i + 1}</span>
                        <div className="flex-1 min-w-0">
                          <div className="text-sm font-semibold truncate">{a.artist}</div>
                          <div className="mt-1.5 h-1.5 rounded-full bg-panel2 overflow-hidden">
                            <div className="h-full rounded-full bg-gradient-to-r from-accent to-accent2 transition-all"
                              style={{ width: `${Math.max(4, (a.count / maxArtist) * 100)}%`, opacity: 0.5 + 0.5 * (a.count / maxArtist) }} />
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="text-xs font-bold tabular-nums flex items-center gap-1 justify-end"><Flame size={11} className="text-accent2" />{a.count}</div>
                          <div className="text-[10px] text-dim tabular-nums mt-0.5">{fmtMin(a.minutes)}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Top brani — suonabili */}
              {stats.topTracks.length > 0 && (
                <section>
                  <div className="flex items-center justify-between gap-2">
                    <SectionTitle title="I tuoi brani" sub="Tocca per riascoltarli" />
                    {queue.length > 1 && (
                      <button onClick={() => play(queue[0], queue)}
                        className="flex items-center gap-1.5 text-xs font-semibold px-3.5 py-1.5 rounded-full bg-accent text-ink hover:brightness-110 transition-all shrink-0 shadow-md mb-[18px]">
                        <Play size={12} fill="currentColor" /> Riascolta tutto
                      </button>
                    )}
                  </div>
                  <div className="bg-panel/85 border border-line/80 rounded-2xl divide-y divide-line/40 overflow-hidden">
                    {stats.topTracks.map((t, i) => {
                      const ref = queue.find((q) => q.videoId === t.videoId);
                      return (
                        <button key={t.title + t.artist} disabled={!ref}
                          onClick={() => ref && play(ref, queue)}
                          className="group/trk w-full flex items-center gap-3 px-3 py-2.5 text-left hover:bg-panel2/50 transition-colors disabled:cursor-default">
                          <span className={`w-5 text-xs font-bold tabular-nums ${i < 3 ? 'text-accent' : 'text-dim'}`}>{i + 1}</span>
                          <div className="w-10 h-10 rounded-lg overflow-hidden bg-panel2 shrink-0 relative ring-1 ring-white/10">
                            <CoverImg src={t.thumbnail} className="w-full h-full object-cover" />
                            {ref && (
                              <span className="absolute inset-0 bg-black/55 opacity-0 group-hover/trk:opacity-100 transition-opacity flex items-center justify-center">
                                <Play size={13} fill="currentColor" className="text-white" />
                              </span>
                            )}
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="text-sm font-semibold truncate">{t.title}</div>
                            <div className="text-[11px] text-dim truncate mt-0.5">{t.artist}</div>
                          </div>
                          <div className="text-right shrink-0">
                            <div className="text-xs font-bold tabular-nums px-2 py-0.5 rounded-full bg-accent/10 text-accent border border-accent/20">{t.count}×</div>
                            <div className="text-[10px] text-dim tabular-nums mt-1">{fmtMin(t.minutes)}</div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}
              </div>

              {/* Generi — proporzionali: peso visivo = peso nei tuoi ascolti */}
              {stats.topGenres.length > 0 && (
                <section>
                  <SectionTitle title="I tuoi generi" sub="Dalle etichette dei brani in libreria" />
                  <div className="flex flex-wrap gap-2 items-center">
                    {stats.topGenres.map((g, gi) => {
                      const max = stats.topGenres[0]?.count ?? 1;
                      const w = g.count / max;
                      return (
                        <span key={g.genre} className="px-3.5 py-1.5 rounded-full border text-xs capitalize transition-colors hover:border-accent/40"
                          style={{
                            backgroundColor: `color-mix(in srgb, var(--color-accent) ${Math.round(4 + w * 14)}%, transparent)`,
                            borderColor: `color-mix(in srgb, var(--color-accent) ${Math.round(14 + w * 30)}%, transparent)`,
                            opacity: 0.65 + w * 0.35,
                          }}>
                          {g.genre} <span className="text-dim tabular-nums">· {g.count}</span>
                          {gi === 0 && <Flame size={11} className="inline ml-1 -mt-0.5 text-accent2" />}
                        </span>
                      );
                    })}
                  </div>
                </section>
              )}
            </div>
          )}
      </div>
          {showYear && <YearReview year={reviewYear} onClose={() => setShowYear(false)} />}
    </motion.div>
  );
}
