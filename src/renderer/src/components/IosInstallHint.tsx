import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Share, SquarePlus, X } from 'lucide-react';
import { hasRemoteConf, isStandalone } from '../remote';
import { isAppleMobileSafari } from '../platform';

const DISMISS_KEY = 'mh-ios-install-hint';

// Su iPhone/iPad non esiste un'app native gratuita distribuibile senza account
// Apple Developer: la via gratuita è la web app installata da Safari. La card
// appare solo nel browser (mai dentro la web app già installata) e solo dopo
// una scelta da conservare (pairing o "senza PC"): iOS copia i cookie
// nell'icona SOLO al momento di "Aggiungi a schermata Home", quindi l'ordine
// corretto è prima configurare, poi installare.
export default function IosInstallHint() {
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem(DISMISS_KEY) === '1'; } catch { return false; }
  });
  const paired = hasRemoteConf();
  const standalone = isStandalone();
  if (!isAppleMobileSafari() || (!paired && !standalone)) return null;
  const close = () => {
    try { localStorage.setItem(DISMISS_KEY, '1'); } catch { /* quota */ }
    setDismissed(true);
  };
  return (
    <AnimatePresence>
      {!dismissed && (
        <motion.div initial={{ opacity: 0, y: 20, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 12, scale: 0.96 }}
          className="w-full bg-panel border border-line rounded-2xl shadow-2xl glow p-4 space-y-3">
          <div className="flex items-start gap-3">
            <span className="w-9 h-9 rounded-xl bg-accent/15 text-accent flex items-center justify-center shrink-0">
              <SquarePlus size={17} />
            </span>
            <div className="flex-1 min-w-0">
              <div className="text-sm font-bold">Usa OPLAY come app gratis</div>
              <div className="text-[11px] text-dim leading-relaxed mt-1.5 space-y-1.5">
                <p>Da questa pagina già configurata tocca <span className="inline-flex items-center gap-1 text-txt"><Share size={12} /> Condividi</span> in Safari, poi <b className="text-txt">«Aggiungi a schermata Home»</b>.</p>
                <p>{paired
                  ? "L'icona si aprirà come app con questo pairing."
                  : "L'icona si aprirà come app e ricorderà la scelta «senza PC»."} Fallo ora: iOS copia questa scelta solo quando crei l'icona.</p>
              </div>
            </div>
            <button onClick={close} title="Chiudi" aria-label="Chiudi il suggerimento di installazione" className="p-1 max-md:min-h-11 max-md:min-w-11 flex items-center justify-center text-dim hover:text-txt shrink-0"><X size={14} /></button>
          </div>
          <button onClick={close}
            className="w-full py-2 rounded-xl bg-gradient-to-r from-accent to-accent2 text-white text-xs font-bold hover:opacity-90">
            Ho capito
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
