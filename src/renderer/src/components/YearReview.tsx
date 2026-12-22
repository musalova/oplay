import { useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { ArrowLeft, Play, Share2, Sparkles, Moon, Sun, Sunrise, Sunset, Flame, Compass, Trophy, CalendarHeart } from 'lucide-react';
import { api } from '../api';
import { useApp } from '../store';
import { CoverImg } from './CoverImg';
import { LoadingState, Empty } from './common';
import { pushBack } from '../backStack';
import { renderYearCard, canvasToBase64, yearCardFileName } from '../wrappedCard';
import { saveBinaryFile } from '../files';
import type { YearReview as YR, TrackRef } from '../../../shared/types';

const fmtMin = (m: number): string =>
  m >= 600 ? `${Math.floor(m / 60)}h ${Math.round(m % 60)}m` : `${Math.round(m)} min`;

const fmtCount = (n: number): string => (Math.round(n) === n ? `${n}` : n.toFixed(1));

// Il wrapped stagionale: aggregazione assoluta dell'anno solare calcolata dal
// PC (cache locale sul telefono — uno snapshot per natura). Visivo massimo,
// sezioni narrative: eroe minuti, top artisti/brani, personalità oraria,
// traguardi (primo ascolto, giorno di picco, streak, scoperte) e confronto
// con l'anno prima. Condivisibile come card canvas tipografica.
export default function YearReview({ year, onClose }: { year: number; onClose: () => void }) {
  const play = useApp((s) => s.play);
  const toast = useApp((s) => s.toast);
  const [rev, setRev] = useState<YR>();
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [sharing, setSharing] = useState(false);

  useEffect(() => {
    let dead = false;
    void api().library.yearReview(year)
      .then((r) => { if (!dead) { setRev(r); setLoading(false); } })
      .catch(() => { if (!dead) { setFailed(true); setLoading(false); } });
    return () => { dead = true; };
  }, [year]);

  useEffect(() => pushBack(() => { onClose(); return true; }), [onClose]);

  const queue: TrackRef[] = useMemo(() => (rev?.topTracks ?? [])
    .filter((t) => t.videoId)
    .map((t) => ({ videoId: t.videoId!, title: t.title, artist: t.artist, thumbnail: t.thumbnail, source: 'library' as const })), [rev]);

  const maxArtist = rev?.topArtists[0]?.count ?? 1;
  const maxDaypart = useMemo(() => {
    if (!rev) return null;
    const d = rev.dayparts;
    const entries: [keyof typeof d, number][] = [['morning', d.morning], ['afternoon', d.afternoon], ['evening', d.evening], ['night', d.night]];
    entries.sort((a, b) => b[1] - a[1]);
    if (!entries[0][1]) return null;
    const total = d.morning + d.afternoon + d.evening + d.night || 1;
    const LABELS = {
      morning: { icon: Sunrise, name: 'del mattino', desc: 'la musica è la tua colazione' },
      afternoon: { icon: Sun, name: 'del pomeriggio', desc: 'il pomeriggio ha la tua colonna sonora' },
      evening: { icon: Sunset, name: 'della sera', desc: 'la sera è il tuo momento' },
      night: { icon: Moon, name: 'della notte', desc: 'la notte è tua — e la musica lo sa' },
    } as const;
    return { ...LABELS[entries[0][0]], pct: Math.round((entries[0][1] / total) * 100) };
  }, [rev]);

  const prevDelta = useMemo(() => {
    if (!rev || rev.prevMinutes == null || !rev.prevMinutes) return null;
    return Math.round(((rev.minutes - rev.prevMinutes) / rev.prevMinutes) * 100);
  }, [rev]);

  const partialCoverage = useMemo(() => {
    if (!rev?.dataStartTs) return false;
    // dati che partono oltre il 15 gennaio: l'anno è raccontato in modo parziale — onestà dichiarata
    return rev.dataStartTs > new Date(year, 0, 15).getTime();
  }, [rev, year]);

  const share = async () => {
    if (!rev || sharing) return;
    setSharing(true);
    try {
      const saved = await saveBinaryFile(yearCardFileName(rev), canvasToBase64(renderYearCard(rev)), 'image/png');
      if (saved) toast(`Card salvata in ${saved} — pronta da condividere`, 'ok');
    } catch { toast('Impossibile creare la card', 'err'); }
    finally { setSharing(false); }
  };

  return (
    <motion.div initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
      className="fixed inset-x-0 top-[var(--banner-h,0px)] bottom-20 max-md:bottom-[calc(4rem+var(--mobile-nav-height))] z-50 bg-bg overflow-y-auto">
      <div className="max-w-2xl mx-auto pb-24">
        <div className="sticky top-0 z-30 px-4 py-2.5 bg-bg/85 backdrop-blur-lg flex items-center justify-between border-b border-line/40">
          <button onClick={onClose} className="flex items-center gap-1.5 text-xs font-medium text-dim hover:text-txt transition-colors px-2 py-1.5 -ml-2 rounded-lg hover:bg-panel2/60">
            <ArrowLeft size={14} /> Indietro
          </button>
          {rev && !rev.empty && (
            <button onClick={() => void share()} disabled={sharing}
              className="flex items-center gap-1.5 text-xs font-semibold px-3.5 py-1.5 rounded-full bg-panel2/90 border border-line/80 text-dim hover:text-txt hover:border-accent/40 disabled:opacity-50 transition-colors">
              <Share2 size={13} /> {sharing ? 'Creo la card…' : 'Condividi'}
            </button>
          )}
        </div>

        {loading && <LoadingState label={`Sto contando il tuo ${year}…`} />}
        {failed && !loading && (
          <Empty icon={<Sparkles size={26} />} title="Niente numeri per ora"
            sub={`Non riesco a leggere il tuo ${year} in musica. Apri questa pagina una volta con il PC raggiungibile: poi resta con te anche offline.`} />
        )}
        {rev && rev.empty && !loading && (
          <Empty icon={<Sparkles size={26} />} title={`Il ${year} è ancora da scrivere`}
            sub="Quando ascolterai musica quest'anno, qui nascerà la tua storia in numeri." />
        )}

        {rev && !rev.empty && !loading && (
          <div className="px-4 pt-6 space-y-8">
            {/* Eroe: i minuti dell'anno */}
            <motion.div initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} transition={{ delay: 0.05 }}
              className="relative overflow-hidden rounded-3xl p-6 md:p-8 border border-accent/25 bg-gradient-to-br from-accent/15 via-panel to-panel">
              <div className="absolute -top-16 -right-16 w-56 h-56 rounded-full bg-accent/20 blur-3xl pointer-events-none" />
              <div className="text-[11px] font-bold uppercase tracking-[0.2em] text-accent/90 flex items-center gap-1.5">
                <Sparkles size={12} /> Il tuo {year} in musica
              </div>
              <div className="mt-3 text-5xl md:text-6xl font-black tracking-tight text-txt tabular-nums leading-none">
                {fmtMin(rev.minutes)}
              </div>
              <div className="mt-2 text-sm text-dim">
                di musica davvero ascoltata — <span className="text-txt font-semibold">{rev.plays} brani</span> suonati
                {rev.likes > 0 && <> e <span className="text-txt font-semibold">{rev.likes}</span> cuori messi</>}
              </div>
              {prevDelta != null && prevDelta !== 0 && (
                <div className="mt-3 inline-flex items-center gap-1.5 text-xs font-bold px-2.5 py-1 rounded-full bg-panel2/80 border border-line/70">
                  <Flame size={11} className={prevDelta > 0 ? 'text-emerald-400' : 'text-dim'} />
                  {prevDelta > 0 ? `+${prevDelta}%` : `${prevDelta}%`} rispetto al {year - 1}
                </div>
              )}
              {partialCoverage && (
                <div className="mt-3 text-[11px] text-dim/80">
                  i tuoi dati partono da {new Date(rev.dataStartTs!).toLocaleDateString('it-IT', { day: 'numeric', month: 'long' })} — l'anno è raccontato da lì
                </div>
              )}
            </motion.div>

            {/* Personalità oraria */}
            {maxDaypart && (
              <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.12 }}
                className="rounded-2xl p-5 border border-line/70 bg-panel/70 flex items-center gap-4">
                <div className="w-12 h-12 rounded-2xl bg-accent/15 border border-accent/25 grid place-items-center shrink-0">
                  <maxDaypart.icon size={22} className="text-accent" />
                </div>
                <div>
                  <div className="font-bold text-txt">Sei un tipo {maxDaypart.name}</div>
                  <div className="text-xs text-dim mt-0.5">{maxDaypart.desc} — il {maxDaypart.pct}% dei tuoi ascolti è in quella fascia</div>
                </div>
              </motion.div>
            )}

            {/* Top artisti */}
            {rev.topArtists.length > 0 && (
              <section>
                <div className="text-[11px] font-bold uppercase tracking-[0.18em] text-dim mb-3">I tuoi artisti del {year}</div>
                <div className="space-y-2.5">
                  {rev.topArtists.slice(0, 5).map((a, i) => (
                    <motion.div key={a.artist} initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.15 + i * 0.05 }}
                      className="flex items-center gap-3">
                      <div className={`w-6 text-right text-sm font-black tabular-nums ${i === 0 ? 'text-accent' : 'text-dim/60'}`}>{i + 1}</div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className={`font-semibold truncate ${i === 0 ? 'text-txt' : 'text-txt/90'}`}>{a.artist}</span>
                          <span className="text-[11px] text-dim tabular-nums shrink-0">{fmtCount(a.count)}× · {fmtMin(a.minutes)}</span>
                        </div>
                        <div className="mt-1 h-1.5 rounded-full bg-panel2/80 overflow-hidden">
                          <motion.div initial={{ width: 0 }} animate={{ width: `${Math.max(4, (a.count / maxArtist) * 100)}%` }}
                            transition={{ delay: 0.3 + i * 0.06, duration: 0.5, ease: 'easeOut' }}
                            className={`h-full rounded-full ${i === 0 ? 'bg-gradient-to-r from-accent to-pink-500' : 'bg-accent/50'}`} />
                        </div>
                      </div>
                    </motion.div>
                  ))}
                </div>
              </section>
            )}

            {/* Top brani suonabili */}
            {queue.length > 0 && (
              <section>
                <div className="text-[11px] font-bold uppercase tracking-[0.18em] text-dim mb-3">I brani che non ti sei tolto dalla testa</div>
                <div className="space-y-1">
                  {rev.topTracks.slice(0, 5).map((t, i) => (
                    <button key={`${t.artist}|${t.title}`} onClick={() => t.videoId && play({ videoId: t.videoId, title: t.title, artist: t.artist, thumbnail: t.thumbnail, source: 'library' }, queue, Math.min(i, queue.length - 1))}
                      className="w-full flex items-center gap-3 px-2 py-2 rounded-xl hover:bg-panel2/60 transition-colors text-left group/tr">
                      <div className={`w-6 text-right text-sm font-black tabular-nums shrink-0 ${i === 0 ? 'text-accent' : 'text-dim/60'}`}>{i + 1}</div>
                      <CoverImg src={t.thumbnail} videoId={t.videoId} className="w-10 h-10 rounded-lg shrink-0 object-cover" />
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-semibold text-txt truncate">{t.title}</div>
                        <div className="text-[11px] text-dim truncate">{t.artist}</div>
                      </div>
                      <div className="text-[11px] text-dim tabular-nums shrink-0">{fmtCount(t.count)}×</div>
                      <Play size={13} className="text-accent opacity-0 group-hover/tr:opacity-100 transition-opacity shrink-0" />
                    </button>
                  ))}
                </div>
              </section>
            )}

            {/* Traguardi */}
            <section>
              <div className="text-[11px] font-bold uppercase tracking-[0.18em] text-dim mb-3">I traguardi del tuo anno</div>
              <div className="grid grid-cols-2 gap-2.5">
                {rev.firstListen && (
                  <div className="rounded-2xl border border-line/70 bg-panel/70 p-4">
                    <CalendarHeart size={16} className="text-accent mb-2" />
                    <div className="text-[11px] text-dim">il primo ascolto del {year}</div>
                    <div className="text-sm font-bold text-txt mt-0.5 leading-tight">{rev.firstListen.title}</div>
                    <div className="text-[11px] text-dim mt-0.5">{rev.firstListen.artist} — {new Date(rev.firstListen.ts).toLocaleDateString('it-IT', { day: 'numeric', month: 'long' })}</div>
                  </div>
                )}
                {rev.peakDay && (
                  <div className="rounded-2xl border border-line/70 bg-panel/70 p-4">
                    <Trophy size={16} className="text-accent mb-2" />
                    <div className="text-[11px] text-dim">il tuo giorno record</div>
                    <div className="text-sm font-bold text-txt mt-0.5">{fmtMin(rev.peakDay.minutes)}</div>
                    <div className="text-[11px] text-dim mt-0.5">il {new Date(rev.peakDay.date + 'T12:00:00').toLocaleDateString('it-IT', { day: 'numeric', month: 'long' })}</div>
                  </div>
                )}
                {rev.streakDays > 1 && (
                  <div className="rounded-2xl border border-line/70 bg-panel/70 p-4">
                    <Flame size={16} className="text-accent mb-2" />
                    <div className="text-[11px] text-dim">la tua serie più lunga</div>
                    <div className="text-sm font-bold text-txt mt-0.5">{rev.streakDays} giorni di fila</div>
                    <div className="text-[11px] text-dim mt-0.5">sempre con la musica addosso</div>
                  </div>
                )}
                {rev.discoveries > 0 && (
                  <div className="rounded-2xl border border-line/70 bg-panel/70 p-4">
                    <Compass size={16} className="text-accent mb-2" />
                    <div className="text-[11px] text-dim">orizzonti nuovi</div>
                    <div className="text-sm font-bold text-txt mt-0.5">{rev.discoveries} artisti scoperti</div>
                    {rev.topDiscovery && <div className="text-[11px] text-dim mt-0.5">il più suonato: {rev.topDiscovery}</div>}
                  </div>
                )}
              </div>
            </section>

            {/* Generi */}
            {rev.topGenres.length > 0 && (
              <section>
                <div className="text-[11px] font-bold uppercase tracking-[0.18em] text-dim mb-3">I tuoi mondi sonori</div>
                <div className="flex flex-wrap gap-2">
                  {rev.topGenres.slice(0, 6).map((g, i) => (
                    <span key={g.genre} className={`px-3 py-1.5 rounded-full text-xs font-semibold border ${i === 0 ? 'bg-accent/15 border-accent/40 text-txt' : 'bg-panel/70 border-line/70 text-dim'}`}>
                      {g.genre}
                    </span>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}
      </div>
    </motion.div>
  );
}
