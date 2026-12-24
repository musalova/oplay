import { useEffect, useState } from 'react';
import { Share2, Copy, Check, Smartphone, Monitor, Globe, BookOpen } from 'lucide-react';
import QRCode from 'qrcode';
import { useApp } from '../store';
import { cloudRelayBase } from '../cloudRelay';
import { shareLinks } from '../../../shared/downloadLinks';

// Card "Condividi OPLAY" in Impostazioni: il progetto cresce se chi lo usa può
// passarlo ad amici e famiglia. Un solo QR (l'hub /download) copre tutte le
// piattaforme; le righe danno i link diretti per piattaforma con copia e
// condivisione di sistema dove disponibile. I link non scadono mai: /dl/*
// sono redirect del relay verso la release GitHub più recente.
export default function ShareCard() {
  const { toast } = useApp();
  const [qr, setQr] = useState('');
  const [copied, setCopied] = useState('');
  const base = cloudRelayBase();
  const links = shareLinks(base || 'https://oplay-relay.oplay-music.workers.dev');

  useEffect(() => {
    let alive = true;
    void QRCode.toDataURL(links.hub, { width: 180, margin: 1, color: { dark: '#f2f2f8', light: '#0a0a0b' } })
      .then((u) => { if (alive) setQr(u); })
      .catch(() => { /* QR decorativo: i link testuali restano */ });
    return () => { alive = false; };
  }, [links.hub]);

  if (!base) return null;

  const copy = async (url: string, what: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(what);
      setTimeout(() => setCopied(''), 1600);
      toast('Link copiato — incollalo dove vuoi', 'ok');
    } catch {
      toast('Copia non riuscita — il link è selezionabile sotto', 'err');
    }
  };

  const share = async (url: string, text: string) => {
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: 'OPLAY', text, url });
        return;
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') return; // utente ha annullato: niente copia di ripiego
      }
    }
    void copy(url, 'share');
  };

  const rows = [
    {
      id: 'android', icon: Smartphone, label: 'Android', url: links.android,
      sub: 'App completa — download offline, radio e scoperte anche senza PC',
      pitch: 'Prova OPLAY gratis su Android — la tua musica, ovunque:',
    },
    {
      id: 'webapp', icon: Globe, label: 'iPhone, iPad e browser', url: links.webapp,
      sub: 'Web app gratis — si apre in Safari e si installa sulla schermata Home, senza PC',
      pitch: 'Prova OPLAY gratis dal browser — anche senza PC:',
    },
    {
      id: 'windows', icon: Monitor, label: 'Windows PC', url: links.windows,
      sub: 'Installer — il centro della tua musica, con masterizzazione CD',
      pitch: 'Prova OPLAY gratis su Windows:',
    },
  ];

  return (
    <div className="bg-panel border border-line/80 rounded-2xl px-5 mb-6 shadow-[0_2px_16px_-8px_rgba(0,0,0,.5)]">
      <div className="py-3 text-xs font-bold text-dim uppercase tracking-wider border-b border-line/50 flex items-center gap-1.5">
        <Share2 size={13} /> Condividi OPLAY
      </div>
      <div className="py-4 flex items-start gap-5 max-md:flex-col">
        {qr && (
          <div className="shrink-0 rounded-xl overflow-hidden border border-line p-1 bg-white/5">
            <img src={qr} alt="QR della pagina download OPLAY" className="w-36 h-36 rounded-lg" />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="text-xs text-dim leading-relaxed mb-3">
            Ti piace OPLAY? Passalo a amici e familiari: è <b className="text-txt">gratis</b> e non serve
            configurare niente. Chi riceve il link sceglie la propria piattaforma dalla pagina di download,
            con la guida passo-passo. Il QR apre la stessa pagina — basta inquadrarlo.
          </div>
          <div className="space-y-2.5">
            {rows.map((r) => (
              <div key={r.id} className="flex items-center gap-3 max-sm:flex-wrap">
                <r.icon size={15} className="text-accent shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-sm text-txt font-medium">{r.label}</div>
                  <div className="text-[11px] text-dim leading-snug">{r.sub}</div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button onClick={() => void copy(r.url, r.id)} title={`Copia il link ${r.label}`} aria-label={`Copia il link ${r.label}`}
                    className="text-[11px] px-2.5 py-1.5 rounded-lg bg-panel2 hover:bg-line text-dim hover:text-txt flex items-center gap-1.5">
                    {copied === r.id ? <Check size={12} className="text-green-400" /> : <Copy size={12} />}
                    {copied === r.id ? 'Copiato' : 'Copia'}
                  </button>
                  <button onClick={() => void share(r.url, r.pitch)} title={`Condividi il link ${r.label}`} aria-label={`Condividi il link ${r.label}`}
                    className="text-[11px] px-2.5 py-1.5 rounded-lg bg-accent text-ink font-bold hover:opacity-90 flex items-center gap-1.5">
                    <Share2 size={12} /> Condividi
                  </button>
                </div>
              </div>
            ))}
          </div>
          <button onClick={() => void copy(links.guida, 'guida')}
            className="mt-3 text-[11px] text-accent hover:underline flex items-center gap-1.5">
            <BookOpen size={12} /> Copia il link della guida: installazione passo-passo con immagini
          </button>
        </div>
      </div>
    </div>
  );
}
