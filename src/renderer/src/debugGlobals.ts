// Debug globals (Fase 2.2): __app/__mhApi/__mhRemote/__selftest/__ytDbg/
// __mhFetchLast/__poDbg NON sono più esposti in produzione normale.
// Si attivano solo con flag esplicito, uno di:
//  - build di sviluppo (vite DEV);
//  - query ?mh-debug=1 (il main Electron la aggiunge da solo quando è
//    lanciato con --remote-debugging-port o OPLAY_DEVTOOLS=1, così gli
//    audit CDP esistenti continuano a funzionare senza modifiche);
//  - localStorage 'mh-debug' = '1' (telefono/web: impostarlo e ricaricare).
// Chi ha CDP o la console ha già pieno controllo della pagina: il flag non
// è una barriera di sicurezza, è igiene — niente handle diagnostici aperti
// per default nell'app installata.
let cached: boolean | null = null;

export function debugGlobalsEnabled(): boolean {
  if (cached !== null) return cached;
  let on = false;
  try {
    const env = (import.meta as unknown as { env?: { DEV?: boolean } }).env;
    if (env?.DEV) on = true;
    if (!on && typeof window !== 'undefined') {
      if (new URLSearchParams(window.location.search).get('mh-debug') === '1') on = true;
      else if (window.localStorage?.getItem('mh-debug') === '1') on = true;
    }
  } catch { /* ambiente senza window/storage: resta spento */ }
  cached = on;
  return on;
}

/** Espone un handle diagnostico su window solo col flag debug attivo. */
export function exposeDebugGlobal(name: string, value: unknown): void {
  if (!debugGlobalsEnabled() || typeof window === 'undefined') return;
  (window as unknown as Record<string, unknown>)[name] = value;
}

/** Oggetto diagnostico mutabile su window (es. __ytDbg): col flag spento
 *  restituisce un oggetto usa-e-getta, le scritture restano innocue. */
export function debugRecord(name: string): Record<string, unknown> {
  if (!debugGlobalsEnabled() || typeof window === 'undefined') return {};
  const w = window as unknown as Record<string, Record<string, unknown>>;
  return (w[name] ??= {});
}
