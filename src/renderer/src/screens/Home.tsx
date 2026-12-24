import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { Sparkles, Disc3, TrendingUp, Music2, Flame, Play, Wand2, ArrowRight, Radio, Plus, Zap, AudioLines, ListMusic, Settings as SettingsIcon, Search, User, Check, Loader2, Clock } from 'lucide-react';
import { useApp } from '../store';
import { api, isRemote } from '../api';
import { isOnline, resyncWhen, pcGone, isStandalone, myUserId } from '../remote';
import { pickHeroIndex, heroThumbUrl, heroSlot, readHeroMemory, writeHeroMemory, HERO_POOL } from '../heroPick';
import { usePersistedState } from '../persist';
import { Shelf, TrackPoster } from '../components/Shelf';
import { CoverImg } from '../components/CoverImg';
import { SectionTitle, Empty, SkeletonCards, Skeleton, ProgressBar, LoadingState } from '../components/common';
import StatsView from '../components/StatsView';
import YearReview from '../components/YearReview';
import { STATIONS } from '../../../shared/types';
import type { AppStats, TrackRef, OnboardArtist, SuggestedTrack } from '../../../shared/types';
import { offlineSuggest, cleanTags } from '../offlineRec';
import { queuePlOp } from '../pendingSync';
import { junkTrack, displayTag } from '../../../shared/taste';

const CACHE_TTL = 10 * 60 * 1000; // Home: cache 10 min — il refetch dei suggerimenti è lento

// Tile stazione come poster: apre la scaletta (vista lista), niente autoplay
function StationPoster({ s, i }: { s: (typeof STATIONS)[number]; i: number }) {
  const openStation = useApp((st) => st.openStation);
  return (
    <motion.button
      onClick={() => openStation({ kind: 'station', id: s.id })}
      initial={{ opacity: 0, x: 14 }} animate={{ opacity: 1, x: 0 }}
      transition={{ duration: 0.3, delay: Math.min(i, 10) * 0.04 }}
      className="poster text-left w-40"
      title={s.desc}>
      <div className={`station-art poster-img w-40 h-40 relative bg-gradient-to-br ${s.grad} flex flex-col justify-end p-3.5`}>
        <Radio size={40} className="absolute top-2 right-2 text-white/20 rotate-12" />
        <div className="font-bold text-sm text-white drop-shadow leading-tight">{s.name}</div>
        <div className="poster-veil">
          <span className="w-10 h-10 rounded-full bg-white text-black flex items-center justify-center shadow-xl">
            <ListMusic size={17} />
          </span>
        </div>
      </div>
      <div className="mt-2 px-0.5 text-[11px] text-dim line-clamp-2 leading-snug">{s.desc}</div>
    </motion.button>
  );
}

// Tile "quick pick" stile Spotify: apre la lista — stazione → Stazioni,
// autogenerata → Playlist. Nessun autoplay: il play lo decide l'utente.
function QuickTile({ icon: Icon, name, sub, autoId, stationId, grad, darkIcon, i }: {
  icon: React.ElementType; name: string; sub: string; grad: string; darkIcon?: boolean; i: number;
  autoId?: string; stationId?: string;
}) {
  const openStation = useApp((st) => st.openStation);
  const openAutoList = useApp((st) => st.openAutoList);
  return (
    <motion.button
      onClick={() => {
        if (autoId) openAutoList(autoId);
        else if (stationId) openStation({ kind: 'station', id: stationId });
      }}
      initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, delay: i * 0.05 }}
      className="quick-tile group relative flex items-center overflow-hidden transition-all text-left">
      <div className={`w-12 h-12 md:w-14 md:h-14 shrink-0 bg-gradient-to-br ${grad} flex items-center justify-center relative`}>
        <Icon size={20} className={`${darkIcon ? 'text-ink' : 'text-white'} drop-shadow-sm`} />
      </div>
      <div className="flex-1 min-w-0 pr-2">
        <div className="font-semibold text-xs md:text-[13px] leading-tight line-clamp-2">{name}</div>
        <div className="max-md:hidden text-[10px] text-dim truncate mt-0.5">{sub}</div>
      </div>
      {/* Badge play solo desktop: su mobile occupava spazio e troncava il nome */}
      <span className="max-md:hidden opacity-0 group-hover:opacity-100 translate-x-1 group-hover:translate-x-0 transition-all mr-2.5 w-8 h-8 rounded-full
        bg-accent text-ink flex items-center justify-center shrink-0 shadow-md">
        <ArrowRight size={14} />
      </span>
    </motion.button>
  );
}

// Poster "Mix <genere>": apre la lista autogenerata (Daily Mix stile Spotify)
function MixPoster({ tag, i }: { tag: string; i: number }) {
  const openAutoList = useApp((st) => st.openAutoList);
  const grads = ['from-indigo-500 to-purple-600', 'from-emerald-500 to-teal-600', 'from-sky-500 to-blue-600', 'from-amber-500 to-orange-600'];
  return (
    <motion.button onClick={() => openAutoList(`genre:${tag}`)}
      initial={{ opacity: 0, x: 14 }} animate={{ opacity: 1, x: 0 }}
      transition={{ duration: 0.3, delay: Math.min(i, 10) * 0.04 }}
      className="poster text-left w-40" title={`Il meglio di ${tag} sui tuoi gusti`}>
      <div className={`station-art poster-img w-40 h-40 relative bg-gradient-to-br ${grads[i % grads.length]} flex flex-col justify-end p-3.5`}>
        <AudioLines size={40} className="absolute top-2 right-2 text-white/20 rotate-12" />
        <div className="font-bold text-sm text-white drop-shadow leading-tight">Mix {displayTag(tag)}</div>
        <div className="poster-veil">
          <span className="w-10 h-10 rounded-full bg-white text-black flex items-center justify-center shadow-xl">
            <ListMusic size={17} />
          </span>
        </div>
      </div>
      <div className="mt-2 px-0.5 text-[11px] text-dim line-clamp-2 leading-snug">Il meglio di {displayTag(tag)} cucito sui tuoi ascolti</div>
    </motion.button>
  );
}

// Onboarding cold-start (come Spotify al primo avvio): "Scegli almeno 3 artisti
// che ami" → il profilo gusti parte già personalizzato invece che dalle classifiche.
function Onboarding({ onDone }: { onDone: () => void }) {
  const [artists, setArtists] = useState<OnboardArtist[]>([]);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [custom, setCustom] = useState('');
  // Caricamento completato (riuscito o no): finché è false si mostrano gli
  // skeleton — prima restavano all'infinito se PC E rete mancavano insieme.
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    void api().rec.onboard().then(setArtists).catch(() =>
      // PC spento: gli artisti proposti vengono dalle classifiche dirette —
      // il seed va in coda e parte alla riconnessione (op tasteSeed).
      import('../direct').then(({ directCharts }) => directCharts()).then((charts) => {
        const seen = new Set<string>();
        // Le chart dirette YouTube non hanno il filtro anti-children/curato
        // dell'onboarding PC: almeno i canali-compilation noti non devono
        // finire tra i seed. Titolo+durata contano: una parola-tema nel nome
        // dell'artista non basta più a scartare musica vera.
        setArtists(charts.filter((t) => t.artist && !junkTrack(t.artist, t.title, t.durationS))
          .map((t) => t.artist).filter((a) => a && !seen.has(a) && !!seen.add(a)).slice(0, 20)
          .map((name) => ({ name })));
      }).catch(() => {})
    ).finally(() => setLoaded(true));
  }, []);
  const toggle = (n: string) => setSel((s) => { const x = new Set(s); if (x.has(n)) x.delete(n); else x.add(n); return x; });
  const addCustom = (v?: string) => { const n = (v ?? custom).trim(); if (n) { setSel((s) => new Set(s).add(n)); setCustom(''); setSuggest([]); } };
  // Suggerimenti reali mentre scrivi: il nome entrare nel profilo è quello
  // giusto, non un refuso. Debounce leggero — l'API è quella della ricerca.
  const [suggest, setSuggest] = useState<string[]>([]);
  useEffect(() => {
    const q = custom.trim();
    if (q.length < 2) { setSuggest([]); return; }
    const t = setTimeout(() => {
      api().yt.suggest(q).then((list) => setSuggest((list ?? []).filter((x) => x.toLowerCase() !== q.toLowerCase()).slice(0, 5))).catch(() => setSuggest([]));
    }, 300);
    return () => clearTimeout(t);
  }, [custom]);
  const finish = async () => {
    setBusy(true);
    // Senza PC (modalità cloud): il seed vive nel profilo locale del
    // dispositivo — la coda lo applica subito ai gusti locali (localData)
    // e lo porta al PC se un giorno arriva. Niente chiamata API: non c'è
    // nessuno che la risponda.
    if (isStandalone()) {
      queuePlOp('tasteSeed', [[...sel]]);
      useApp.getState().toast(`Perfetto — i tuoi mix nascono da questi ${sel.size} artisti`, 'ok');
      setBusy(false); onDone(); return;
    }
    try { await api().library.tasteSeed([...sel]); useApp.getState().toast(`Perfetto — costruisco i tuoi mix su ${sel.size} artisti`, 'ok'); }
    catch {
      if (isRemote() && !isOnline()) {
        queuePlOp('tasteSeed', [[...sel]]);
        useApp.getState().toast(`${pcGone()} — i tuoi artisti saranno salvati ${resyncWhen()}`, 'info');
      } else useApp.getState().toast('Non sono riuscito a salvare i gusti — riprova', 'err');
    }
    finally { setBusy(false); onDone(); }
  };
  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}
      className="m-4 md:m-6 rounded-2xl border border-line bg-panel/80 backdrop-blur p-5 md:p-8 relative overflow-hidden">
      <div className="absolute -top-20 -right-20 w-64 h-64 rounded-full bg-accent/20 blur-3xl pointer-events-none" />
      <div className="relative">
        <div className="text-[11px] font-bold tracking-[0.25em] text-accent uppercase mb-2 flex items-center gap-2"><Sparkles size={12} /> Benvenuto</div>
        <h1 className="text-2xl md:text-3xl font-black tracking-tight">Quali artisti ami?</h1>
        <p className="text-sm text-dim mt-1.5 max-w-xl">Scegline almeno 3: stazioni, mix e suggerimenti partono subito sui tuoi gusti. Puoi cambiare idea quando vuoi — l'app impara da ogni ascolto.</p>
        <div className="flex flex-wrap gap-2 mt-5">
          {artists.map((a) => {
            const on = sel.has(a.name);
            return (
              <button key={a.name} onClick={() => toggle(a.name)} aria-pressed={on}
                className={`flex items-center gap-2 pl-1 pr-3 py-1 rounded-full border text-sm transition-all
                  ${on ? 'bg-accent text-ink border-accent shadow-lg shadow-accent/30 scale-[1.03]' : 'bg-panel2/70 border-line text-txt hover:border-accent/50'}`}>
                <span className="w-7 h-7 rounded-full bg-black/30 overflow-hidden flex items-center justify-center shrink-0">
                  <CoverImg src={a.thumbnail} className="w-full h-full object-cover" icon={<User size={13} className="opacity-70" />} />
                </span>
                {a.name}{on && <Check size={13} />}
              </button>
            );
          })}
          {[...sel].filter((n) => !artists.some((a) => a.name === n)).map((n) => (
            <button key={n} onClick={() => toggle(n)} aria-pressed="true" className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-accent text-ink border border-accent text-sm">{n} <Check size={13} /></button>
          ))}
          {!loaded ? [72, 96, 60, 84, 68, 90, 76].map((w, i) => (
            <Skeleton key={i} className="h-8 rounded-full" style={{ width: w }} />
          )) : artists.length === 0 && (
            <p className="text-xs text-dim py-2 max-w-md">Artisti suggeriti non disponibili senza connessione — scrivi i nomi che ami nel campo qui sotto.</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3 mt-6">
          <div className="relative">
            <input aria-label="Altro artista" value={custom} onChange={(e) => setCustom(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addCustom(); }}
              placeholder="Altro artista…" className="bg-panel2 border border-line rounded-full px-4 py-2 text-sm outline-none focus:border-accent w-52" />
            {custom && <button onClick={() => addCustom()} aria-label={`Aggiungi ${custom}`} title="Aggiungi" className="absolute right-0 top-1/2 -translate-y-1/2 min-h-11 min-w-11 flex items-center justify-center text-accent"><Plus size={16} /></button>}
            {suggest.length > 0 && (
              <div className="absolute left-0 right-0 top-full mt-1.5 rounded-xl border border-line bg-panel shadow-xl shadow-black/40 overflow-hidden z-20">
                {suggest.map((n) => (
                  <button key={n} onClick={() => addCustom(n)}
                    className="w-full text-left px-4 py-2 text-sm hover:bg-panel2 flex items-center gap-2 transition-colors">
                    <User size={12} className="text-dim shrink-0" /><span className="truncate">{n}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="flex-1" />
          <button onClick={onDone} className="text-xs text-dim hover:text-txt px-3 py-2">Salta per ora</button>
          <button onClick={() => void finish()} disabled={sel.size < 3 || busy}
            className="btn-hero btn-hero-play disabled:opacity-40 disabled:hover:transform-none">
            {busy ? <Loader2 size={17} className="animate-spin" /> : <Play size={17} fill="currentColor" />}
            {sel.size < 3 ? `Scegli ancora ${3 - sel.size}` : 'Inizia'}
          </button>
        </div>
      </div>
    </motion.div>
  );
}

export default function Home() {
  const { library, nav, homeCache, setHomeCache, cdQueue, play } = useApp();
  const [onboarded, setOnboarded] = usePersistedState('mh-pref-onboarded', false);
  const [stats, setStats] = useState<AppStats>();
  const [recent, setRecent] = useState<TrackRef[]>([]);
  const [mixTags, setMixTags] = useState<string[]>([]);
  // Suggerimenti calcolati in locale quando il PC è giù: non entrano in
  // homeCache (restano per-sessione) — al ritorno del PC il refresh TTL
  // ripristina quelli del motore vero.
  const [suggLocal, setSuggLocal] = useState<SuggestedTrack[]>([]);
  const sugg = homeCache?.sugg.length ? homeCache.sugg : suggLocal;
  const charts = homeCache?.charts ?? [];
  const [loading, setLoading] = useState(!homeCache);
  const [showStats, setShowStats] = useState(false);
  const [showYear, setShowYear] = useState(false);
  // La stagione del wrapped: 15-31 dicembre per l'anno in corso, gennaio per
  // quello appena finito. Fuori stagione niente banner — resta il link nelle
  // statistiche. La chiusura è ricordata per utente+anno (non torna invadente).
  const yearSeason = (() => {
    const n = new Date();
    if (n.getMonth() === 11 && n.getDate() >= 15) return n.getFullYear();
    if (n.getMonth() === 0) return n.getFullYear() - 1;
    return null;
  })();
  const yrDismissKey = yearSeason != null ? `mh-yr-dismissed:u${myUserId()}:${yearSeason}` : '';
  const [yrDismissed, setYrDismissed] = usePersistedState<boolean>(yrDismissKey || 'mh-yr-null', false);
  const [weekMin, setWeekMin] = useState<number>();

  const load = async (force = false) => {
    void api().library.stats().then(setStats).catch(() => {});
    void api().library.listenStats(7).then((w) => setWeekMin(w.minutes)).catch(() => {});
    if (!force && homeCache && Date.now() - homeCache.at < CACHE_TTL) {
      // Cache fresca ma shelf "Per te" vuota (tipico: ultima visita a PC
      // spento): il motore locale la riempie comunque — prima restava vuota
      // fino a scadenza TTL pur avendo i dati per calcolarla.
      if (!homeCache.sugg.length) {
        const st = useApp.getState();
        void offlineSuggest(st.library, st.remoteLikeList).then((v) => setSuggLocal(v.slice(0, 16))).catch(() => {});
      }
      return;
    }
    setLoading(true);
    try {
      // allSettled per DISTINGUERE "PC irraggiungibile" da "lista davvero
      // vuota": il primo caso non deve mai spianare la cache buona.
      const [sR, cR] = await Promise.allSettled([
        api().rec.suggest(),
        api().yt.charts(useApp.getState().settings?.country ?? 'IT'),
      ]);
      const s = sR.status === 'fulfilled' ? sR.value : [];
      const c = cR.status === 'fulfilled' ? cR.value : [];
      const st = useApp.getState();
      // PC spento e niente suggerimenti: li genero offline da gusti cachati
      // + upNext diretto (senza toccare homeCache: a PC acceso tornano i veri)
      if (s.length) setSuggLocal([]);
      else void offlineSuggest(st.library, st.remoteLikeList).then((v) => setSuggLocal(v.slice(0, 16))).catch(() => {});
      // Scrittura per parte: una fetch fallita conserva l'ultima copia valida
      // di quella sezione — sugg e charts sopravvivono indipendentemente.
      const suggNext = sR.status === 'fulfilled' ? s.slice(0, 16) : (homeCache?.sugg ?? []);
      const chartsNext = cR.status === 'fulfilled' ? c.slice(0, 12) : (homeCache?.charts ?? []);
      if (suggNext.length || chartsNext.length || homeCache) setHomeCache(suggNext, chartsNext);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    void api().library.stats().then(setStats).catch(() => {});
    void api().library.recent(10).then(setRecent).catch(() => {});
    // Tag/generi del profilo per la shelf "I tuoi mix"
    void Promise.all([api().library.taste('tag'), api().library.taste('genre')]).then(([tags, genres]) => {
      const all = [...tags, ...genres].filter((r) => r.weight > 0.3).sort((a, b) => b.weight - a.weight);
      setMixTags(cleanTags(all.map((r) => r.value)).slice(0, 6));
    }).catch(() => {
      // PC spento: "I tuoi mix" dai generi della libreria cachata
      const count = new Map<string, number>();
      for (const t of useApp.getState().library)
        if (t.genre) count.set(t.genre, (count.get(t.genre) ?? 0) + 1 + (t.liked ? 2 : 0));
      setMixTags(cleanTags([...count.entries()].sort((a, b) => b[1] - a[1]).map(([g]) => g)).slice(0, 6));
    });
  }, [library.length]);

  const hour = new Date().getHours();
  const greet = hour < 13 ? 'Buongiorno' : hour < 19 ? 'Buon pomeriggio' : 'Buonasera';
  const cdMin = cdQueue.reduce((s, t) => s + (t.durationS ?? 210), 0) / 60;
  // Stessa capienza scelta nel CD Builder (74/80): banner e Builder devono
  // mostrare la stessa verità — prima qui era hardcoded a 80
  const [audioCap] = usePersistedState('mh-pref-audiocap', 80);

  // Il titolo in vetrina: rotazione a finestre di 20 minuti sui migliori
  // suggerimenti (o della classifica in fallback) — prima era sempre sugg[0],
  // deterministico: la stessa copertina per giorni, e per giunta duplicata
  // nel primo poster della shelf "Per te". Stabile dentro la finestra (niente
  // flicker tra aperture), varietà nel corso del giorno. Guardrail: mai un
  // brano appena ascoltato, mai lo stesso della finestra precedente.
  const heroPool: (SuggestedTrack | TrackRef)[] = (sugg.length ? sugg : charts).slice(0, HERO_POOL) as (SuggestedTrack | TrackRef)[];
  const heroKey = `mh-hero-last:u${myUserId()}`;
  const slot = heroSlot();
  const lastVid = (() => { try { return readHeroMemory(localStorage.getItem(heroKey), slot); } catch { return undefined; } })();
  const recentVids = new Set(recent.map((t) => t.videoId).filter((v): v is string => !!v));
  const heroIdx = pickHeroIndex(heroPool, { lastVid, recentVids });
  const hero = heroIdx >= 0 ? heroPool[heroIdx] : undefined;
  const heroReason = hero && 'reason' in hero ? (hero as SuggestedTrack).reason : undefined;
  // Memoria anti-ripetizione: serve quando la lista si rigenera sotto lo
  // stesso indice — senza, la finestra nuova potrebbe riproporre lo stesso.
  // Slot-aware: il vid salvato porta la finestra in cui è stato mostrato e
  // l'esclusione scatta solo dalla finestra successiva — salvare il brano in
  // vetrina NON lo auto-esclude (altrimenti a ogni re-render il pick
  // rimbalza sul candidato accanto: copertina che alterna due brani).
  useEffect(() => {
    if (!hero?.videoId) return;
    try { localStorage.setItem(heroKey, writeHeroMemory(hero.videoId, slot)); } catch { /* quota */ }
  }, [hero?.videoId, heroKey, slot]);
  const { url: heroBg, fallback: heroBgFallback } = heroThumbUrl(hero?.thumbnail);
  // Precarica il backdrop dell'hero: senza questo l'immagine appare a scatti
  // (metà scaricata o in ritardo); con la preload entra in fade, già decodificata.
  // maxresdefault non esiste per tutti i video ytimg → catena di fallback.
  const [heroBgReady, setHeroBgReady] = useState('');
  useEffect(() => {
    if (!heroBg) { setHeroBgReady(''); return; }
    // YouTube serve il placeholder grigio 120×90 (200 OK!) per i maxres
    // mancanti: lo riconosciamo dalle dimensioni e passiamo al fallback.
    const bad = (im: HTMLImageElement) => im.naturalWidth === 120 && im.naturalHeight === 90;
    const tryLoad = (url: string | undefined, next?: string) => {
      if (!url) return;
      const im = new Image();
      im.onload = () => { if (!bad(im)) setHeroBgReady(url); else if (next) tryLoad(next); };
      im.onerror = () => { if (next) tryLoad(next); };
      im.src = url;
    };
    tryLoad(heroBg, heroBgFallback);
  }, [heroBg, heroBgFallback]);

  // Cold start: profilo senza gusti → onboarding "scegli gli artisti che ami"
  const coldStart = !!stats && stats.topArtists.length === 0 && library.length === 0 && !onboarded;

  return (
    <div className="overflow-y-auto h-full relative">
      {/* Mobile: Impostazioni non è nella barra inferiore → ingranaggio in alto a destra (come Spotify) */}
      <header className="home-header">
        <div>
          <h1>{greet}.</h1>
          <p>La tua musica, pronta per il CD.</p>
        </div>
        <div className="home-tools">
          <button onClick={() => nav('search')} title="Cerca musica (Ctrl+K)" aria-label="Cerca musica" className="home-tool"><Search size={17} /></button>
          <button onClick={() => nav('settings')} title="Impostazioni" aria-label="Impostazioni" className="home-tool"><SettingsIcon size={17} /></button>
        </div>
      </header>

      {coldStart && <Onboarding onDone={() => { setOnboarded(true); void load(true); void api().library.stats().then(setStats).catch(() => {}); }} />}

      {/* ===== HERO cinematografico stile Netflix ===== */}
      {coldStart ? null : loading && !hero ? (
        /* Skeleton hero: stessa altezza del vero hero — niente salto di layout
           quando arriva il brano in vetrina */
        <div className="hero m-4 mb-2 md:m-6 md:mb-2 bg-panel border border-line">
          <div className="relative p-5 pb-5 md:p-8 md:pb-7 max-w-2xl w-full space-y-3">
            <LoadingState label="Preparo i tuoi prossimi ascolti…" detail="Mix, scoperte e musica scelta per te." layout="inline" />
            <Skeleton className="h-9 w-2/3" />
            <Skeleton className="h-4 w-1/3" />
            <div className="flex gap-3 pt-3">
              <Skeleton className="h-10 w-32 rounded-lg" />
              <Skeleton className="h-10 w-36 rounded-lg" />
            </div>
          </div>
        </div>
      ) : hero ? (
        <div className="hero m-4 mb-2 md:m-6 md:mb-2">
          {heroBgReady && <div className="hero-bg" style={{ backgroundImage: `url(${heroBgReady})` }} />}
          <div className="hero-fade" />
          <div className="relative w-full p-5 pb-5 md:p-8 md:pb-7 flex items-end justify-between gap-6">
            <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4 }}
              className="max-w-xl min-w-0 flex-1">
              <div className="flex items-center gap-3.5 sm:block">
                <div className="sm:hidden w-16 h-16 rounded-xl bg-panel2 overflow-hidden shrink-0 ring-1 ring-white/20 shadow-xl">
                  <CoverImg src={heroBgReady || hero.thumbnail} videoId={hero.videoId} eager
                    className="w-full h-full object-cover" icon={<Disc3 size={26} className="text-accent" />} />
                </div>
                <div className="min-w-0">
                  <div className="inline-flex items-center gap-1.5 text-[10px] font-bold tracking-[0.2em] text-accent uppercase px-2.5 py-1 rounded-full bg-accent/12 border border-accent/25 mb-2">
                    <Sparkles size={11} /> Scelto per te
                  </div>
                  <h1 className="hero-title text-2xl sm:text-3xl md:text-4xl font-black tracking-tight leading-tight line-clamp-2">{hero.title}</h1>
                </div>
              </div>
              <div className="text-sm sm:text-base text-white/85 mt-1.5 font-medium truncate">{hero.artist}</div>
              {heroReason && (
                <div className="inline-flex items-center gap-1.5 text-[11px] text-white/75 mt-2 px-2.5 py-1 rounded-full bg-white/8 border border-white/10 backdrop-blur-sm max-w-full truncate">
                  {heroReason}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2.5 mt-4 sm:mt-5">
                <button onClick={() => play(hero, sugg.length ? sugg : charts)}
                  className="btn-hero btn-hero-play">
                  <Play size={18} fill="currentColor" /> Riproduci
                </button>
                <button onClick={() => nav('cd')} className="btn-hero btn-hero-ghost">
                  <Wand2 size={16} /> Componi un CD
                </button>
                {!isStandalone() && (
                  <button onClick={() => void useApp.getState().downloadToCd(hero)}
                    className="btn-hero btn-hero-ghost !px-3.5" title="Scarica e aggiungi al CD">
                    <Plus size={17} /> CD
                  </button>
                )}
              </div>
            </motion.div>
            {/* Copertina in vetrina (desktop/tablet): nitida con alone vinile dietro */}
            <motion.div initial={{ opacity: 0, scale: 0.94 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.45, delay: 0.08 }}
              onClick={() => play(hero, sugg.length ? sugg : charts)}
              className="hidden sm:flex items-center shrink-0 relative cursor-pointer group/herocov mr-2 md:mr-4">
              <div className="hidden lg:block absolute -right-8 w-36 h-36 md:w-40 md:h-40 rounded-full border border-white/15 shadow-xl transition-transform duration-300 group-hover/herocov:translate-x-2.5
                bg-[repeating-radial-gradient(circle_at_center,#14171d_0px,#14171d_2px,#1e242e_3px,#1e242e_4px)]">
                <div className="absolute inset-[38%] rounded-full bg-gradient-to-br from-accent to-accent2 opacity-90" />
                <div className="absolute inset-[47%] rounded-full bg-bg" />
              </div>
              <div className="relative w-36 h-36 md:w-44 md:h-44 rounded-2xl bg-panel2 overflow-hidden ring-1 ring-white/20 shadow-[0_24px_60px_-14px_rgba(0,0,0,.95)]">
                <CoverImg src={heroBgReady || hero.thumbnail} videoId={hero.videoId} eager
                  className="w-full h-full object-cover transition-transform duration-500 group-hover/herocov:scale-105"
                  icon={<Disc3 size={48} className="text-accent" />} />
                <div className="absolute inset-0 bg-black/35 opacity-0 group-hover/herocov:opacity-100 transition-opacity flex items-center justify-center">
                  <span className="w-12 h-12 rounded-full bg-accent text-ink flex items-center justify-center shadow-2xl">
                    <Play size={20} fill="currentColor" className="ml-0.5" />
                  </span>
                </div>
              </div>
            </motion.div>
          </div>
        </div>
      ) : (
        <div className="m-4 md:m-6 mb-2 hero" style={{ minHeight: 220 }}>
          <div className="hero-fade" />
          <div className="relative p-6 md:p-8">
            <h1 className="hero-title text-3xl md:text-4xl font-black tracking-tight">
              <span className="neon-text [text-shadow:none]">{greet}.</span>
            </h1>
            <p className="text-dim mt-2 max-w-lg">Cerca un brano o avvia una stazione: la tua musica, pronta per il CD della macchina.</p>
            <div className="flex flex-wrap gap-3 mt-5">
              <button onClick={() => nav('search')} className="btn-hero btn-hero-play"><Play size={18} fill="currentColor" /> Cerca musica</button>
              <button onClick={() => nav('cd')} className="btn-hero btn-hero-ghost"><Wand2 size={17} /> Componi un CD</button>
            </div>
          </div>
        </div>
      )}

      <div className="home-sections px-6 pb-8 space-y-9">
        {/* ===== Quick pick stile Spotify: accesso diretto alle autogenerate ===== */}
        <div className="grid grid-cols-2 md:grid-cols-3 gap-3 mt-4">
          <QuickTile i={0} icon={Sparkles} name="Il tuo mix" sub="Su misura per te" autoId="mix" grad="from-accent to-accent2" darkIcon />
          <QuickTile i={1} icon={Flame} name="Più ascoltate" sub="I tuoi top brani" autoId="top" grad="from-amber-500 to-red-500" />
          <QuickTile i={2} icon={Zap} name="Scoperte per te" sub="Nuove affinità" autoId="scoperte" grad="from-emerald-400 to-teal-600" darkIcon />
          <QuickTile i={3} icon={AudioLines} name="Nuove uscite" sub="Uscite recenti" autoId="nuove" grad="from-amber-400 to-orange-600" darkIcon />
          <QuickTile i={4} icon={Radio} name="La tua stazione" sub="Radio continua" stationId="per-te" grad="from-teal-400 to-cyan-600" darkIcon />
          <QuickTile i={5} icon={TrendingUp} name="Novità per te" sub="Fresche sui tuoi gusti" stationId="novita-te" grad="from-yellow-400 to-amber-500" darkIcon />
        </div>

        {/* CD in lavorazione: banner compatto */}
        {cdQueue.length > 0 && (
          <motion.button initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}
            onClick={() => nav('cd')}
            className="w-full text-left bg-panel/80 border border-accent/30 rounded-2xl p-3.5 flex items-center gap-4 card-hover">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-accent to-accent2 flex items-center justify-center shrink-0 glow">
              <Disc3 size={18} className="text-ink" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-sm font-semibold">CD in lavorazione · {cdQueue.length} brani</div>
              <div className="mt-1.5 max-w-xs"><ProgressBar pct={(cdMin / audioCap) * 100} /></div>
            </div>
            <div className="text-xs text-dim tabular-nums">{cdMin.toFixed(0)} / {audioCap} min</div>
            <span className="text-xs text-accent font-semibold flex items-center gap-1">Continua <ArrowRight size={13} /></span>
          </motion.button>
        )}

        {/* Banner anno in musica — solo in stagione wrapped e se non chiuso */}
        {yearSeason != null && !yrDismissed && (
          <motion.button initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
            onClick={() => setShowYear(true)}
            className="relative w-full text-left rounded-2xl p-4 overflow-hidden border border-accent/35 bg-gradient-to-r from-accent/20 via-panel to-pink-500/10 hover:border-accent/60 transition-colors group/yr">
            <div className="absolute -top-10 -right-10 w-36 h-36 rounded-full bg-accent/25 blur-2xl pointer-events-none" />
            <div className="flex items-center gap-3.5">
              <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-accent to-pink-500 flex items-center justify-center shrink-0">
                <Sparkles size={18} className="text-white" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-sm font-bold text-txt">Il tuo {yearSeason} in musica è pronto</div>
                <div className="text-xs text-dim mt-0.5">minuti veri, artisti, scoperte e il tuo giorno record — la tua storia dell'anno</div>
              </div>
              <span className="text-xs text-accent font-semibold flex items-center gap-1 shrink-0">Aprilo <ArrowRight size={13} /></span>
            </div>
            <span onClick={(e) => { e.stopPropagation(); setYrDismissed(true); }}
              className="absolute top-2 right-2.5 text-dim/60 hover:text-txt text-sm px-1.5 py-0.5 rounded cursor-pointer" title="Nascondi fino all'anno prossimo">×</span>
          </motion.button>
        )}

        {/* Statistiche compatte — il tap apre la vista completa degli ascolti */}
        {stats && (stats.trackCount + stats.totalMinutes + stats.burnedCount + stats.playlistCount) > 0 && (
          <button onClick={() => setShowStats(true)} title="Apri le tue statistiche di ascolto"
            className="w-full flex items-center justify-between flex-wrap gap-3 text-sm text-left rounded-2xl px-4 py-3 bg-panel/70 border border-line/80 hover:border-accent/45 hover:bg-panel2/60 transition-all group/stats">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              {[
                { icon: Music2, label: 'brani', value: stats.trackCount },
                { icon: Flame, label: 'minuti', value: stats.totalMinutes },
                { icon: Disc3, label: 'CD masterizzati', value: stats.burnedCount },
                { icon: TrendingUp, label: 'playlist', value: stats.playlistCount },
              ].filter(({ value }) => value > 0).map(({ icon: Icon, label, value }) => (
                <div key={label} className="flex items-center gap-2 text-dim">
                  <Icon size={14} className="text-accent shrink-0" />
                  <span className="font-bold text-txt tabular-nums">{value}</span> {label}
                </div>
              ))}
              {weekMin != null && weekMin > 0 && (
                <span className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-accent2/12 border border-accent2/25 text-xs text-dim" title="Minuti ascoltati davvero negli ultimi 7 giorni">
                  <Clock size={12} className="text-accent2" />
                  <span className="font-bold text-txt tabular-nums">{weekMin >= 60 ? `${Math.floor(weekMin / 60)}h${weekMin % 60 ? ` ${Math.round(weekMin % 60)}m` : ''}` : `${weekMin} min`}</span> questa settimana
                </span>
              )}
            </div>
            <span className="text-xs font-semibold text-accent flex items-center gap-1 group-hover/stats:translate-x-0.5 transition-transform">
              Statistiche <ArrowRight size={13} />
            </span>
          </button>
        )}

        {/* ===== Shelf: le tue stazioni ===== */}
        <section>
          <SectionTitle title="Le tue stazioni" sub="Apri la scaletta: radio infinita sui tuoi gusti"
            action={<button onClick={() => nav('stations')} className="text-xs text-accent hover:underline">Tutte le stazioni →</button>} />
          <Shelf>
            {STATIONS.filter((s) => s.group === 'per-te').map((s, i) => <StationPoster key={s.id} s={s} i={i} />)}
          </Shelf>
        </section>

        {/* ===== Shelf: i tuoi mix di genere (Daily Mix stile Spotify) ===== */}
        {mixTags.length > 0 && (
          <section>
            <SectionTitle title="I tuoi mix" sub="Una playlist per ogni genere che ami"
              action={<button onClick={() => nav('playlists')} className="text-xs text-accent hover:underline">Tutte le playlist →</button>} />
            <Shelf>
              {mixTags.map((t, i) => <MixPoster key={t} tag={t} i={i} />)}
            </Shelf>
          </section>
        )}

        {/* ===== Shelf: per te ===== */}
        <section>
          <SectionTitle title="Per te" sub="Basato sui tuoi gusti, verificato su più fonti"
            action={<button onClick={() => load(true)} disabled={loading} className="text-xs text-dim hover:text-txt flex items-center gap-1.5">
              {loading && <Loader2 size={11} className="animate-spin" />}{loading ? 'Aggiorno…' : 'Aggiorna'}</button>} />
          {loading && sugg.length === 0 ? <SkeletonCards n={6} /> : sugg.length === 0 ? (
            <Empty icon={<Sparkles size={32} />}
              title={library.length ? 'Sto imparando i tuoi gusti…' : 'Nessun suggerimento ancora'}
              sub="Ascolta e metti like: OPLAY impara e ti propone brani coerenti." />
          ) : (
            // L'hero in vetrina esce dalla shelf: lo stesso brano non deve
            // apparire due volte nella stessa schermata (coda = lista visibile).
            <Shelf>{sugg.filter((t) => t.videoId !== hero?.videoId).map((t, i, vis) => <TrackPoster key={t.videoId + i} t={t} i={i} queue={vis} />)}</Shelf>
          )}
        </section>

        {/* ===== Shelf: classifica con numeri stile Top 10 ===== */}
        <section>
          <SectionTitle title="In classifica ora" sub="Top brani YouTube Music"
            action={<button onClick={() => nav('trends')} className="text-xs text-accent hover:underline">Trend Radar →</button>} />
          {loading && charts.length === 0 ? <SkeletonCards n={6} /> : charts.length === 0 ? (
            <Empty icon={<TrendingUp size={32} />} title="Classifiche non disponibili" sub="Controlla la connessione." />
          ) : (
            <Shelf>{charts.map((t, i) => <TrackPoster key={t.videoId + i} t={t} i={i} queue={charts} rank={i < 10 ? i + 1 : undefined} />)}</Shelf>
          )}
        </section>

        {/* ===== Shelf: ascoltati di recente ===== */}
        {recent.length > 0 && (
          <section>
            <SectionTitle title="Ascoltati di recente" sub="Riprendi da dove eri rimasto" />
            <Shelf>{recent.map((t, i) => <TrackPoster key={t.videoId + i} t={t} i={i} queue={recent} />)}</Shelf>
          </section>
        )}
      </div>
      {showStats && <StatsView onClose={() => setShowStats(false)} />}
      {showYear && yearSeason != null && <YearReview year={yearSeason} onClose={() => setShowYear(false)} />}
    </div>
  );
}
