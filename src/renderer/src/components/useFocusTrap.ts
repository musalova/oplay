import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';

// Focus trap condiviso per dialog/overlay/menu (Fase 2.9 accessibilità).
// Un solo posto per: focus iniziale dentro l'overlay, Tab che cicla senza
// uscire dietro lo sfondo, Escape che chiude, ritorno del focus al trigger
// alla chiusura. Gli overlay annidati (es. menu sleep dentro NowPlaying)
// si impilano: solo quello in cima risponde a Tab/Escape, gli altri restano
// in attesa — altrimenti un Esc chiuderebbe tutto insieme.
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), ' +
  'textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const stack: symbol[] = [];

function focusables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)]
    .filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden');
}

export interface FocusTrapOptions {
  /** Overlay montato/aperto. Default: true (il componente esiste solo da aperto). */
  active?: boolean;
  /** Chiusura da Escape. Senza onClose, Escape non fa nulla (es. gate non chiudibile). */
  onClose?: () => void;
  /** 'first' = primo controllo, 'container' = il contenitore stesso, o un selettore CSS. */
  initialFocus?: 'first' | 'container' | string;
  /** Riporta il focus all'elemento che ce l'aveva prima dell'apertura. Default: true. */
  returnFocus?: boolean;
}

export function useFocusTrap(ref: RefObject<HTMLElement | null>, opts: FocusTrapOptions = {}): void {
  const { active = true, initialFocus = 'first', returnFocus = true } = opts;
  // onClose cambia identità a ogni render in molti chiamanti: in un ref,
  // così l'effect si registra una volta sola e il focus iniziale non si ripete.
  const closeRef = useRef(opts.onClose);
  closeRef.current = opts.onClose;

  useEffect(() => {
    const root = ref.current;
    if (!active || !root) return;
    const id = Symbol('focus-trap');
    stack.push(id);
    const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!root.hasAttribute('tabindex')) root.tabIndex = -1;

    // Focus iniziale: un frame dopo il mount, così le animazioni di ingresso
    // (framer-motion) non rubano/annullano lo spostamento.
    const raf = requestAnimationFrame(() => {
      if (stack[stack.length - 1] !== id) return; // già coperto da un overlay più recente
      const target = initialFocus === 'container'
        ? root
        : initialFocus === 'first'
          ? (focusables(root)[0] ?? root)
          : (root.querySelector<HTMLElement>(initialFocus) ?? focusables(root)[0] ?? root);
      target.focus({ preventScroll: true });
    });

    const onKey = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== id) return; // risponde solo l'overlay in cima
      if (e.key === 'Escape' && closeRef.current) {
        e.preventDefault();
        e.stopPropagation();
        closeRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = focusables(root);
      if (!items.length) { e.preventDefault(); root.focus({ preventScroll: true }); return; }
      const first = items[0];
      const last = items[items.length - 1];
      const cur = document.activeElement;
      if (e.shiftKey && (cur === first || cur === root || !root.contains(cur))) {
        e.preventDefault(); last.focus({ preventScroll: true });
      } else if (!e.shiftKey && (cur === last || !root.contains(cur))) {
        e.preventDefault(); first.focus({ preventScroll: true });
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('keydown', onKey, true);
      const i = stack.indexOf(id);
      if (i >= 0) stack.splice(i, 1);
      // Ritorno al trigger solo se il focus è ancora "nostro" (dentro
      // l'overlay o caduto su body): se l'utente ha già cliccato altrove
      // non gli rubiamo il focus da sotto le dita.
      const cur = document.activeElement;
      if (returnFocus && prevFocus?.isConnected && prevFocus !== document.body
        && (cur === document.body || root.contains(cur))) {
        prevFocus.focus({ preventScroll: true });
      }
    };
    // initialFocus/returnFocus sono scelte di mount: non ri-registrare se cambiano.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, ref]);
}
