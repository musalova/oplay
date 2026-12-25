// Manifest UNICO di tutti gli audit end-to-end (scripts/audit-*.mjs).
// Fase 2.3: prima il runner ne conosceva 6 e gli altri 24 erano orfani
// silenziosi (nessuno sapeva se giravano ancora, né perché non nel gate).
// Ora ogni audit è classificato, e tests/audit-manifest.test.ts fallisce se
// un audit-*.mjs non è qui dentro (o viceversa).
//
// Categorie:
//   core    — gate pre-release (`npm run audit`): invarianti esplosi in
//             produzione almeno una volta. NON allargare senza averlo
//             validato sul PC: un falso rosso nel gate erode la fiducia.
//   full    — core + lenti (`npm run audit:full`): riproduzione realtime,
//             riciclo multi-rigenerazione.
//   manuale — fuori dal gate per un motivo dichiarato (`reason`): device
//             adb, PC reale+token, rete/YouTube, screenshot da ispezionare,
//             profilo reale, o semplicemente non ancora validato nel runner.
//             Si eseguono espliciti: node scripts/run-audits.mjs --only=<id>
//             (argomenti extra dopo `--`, es. --only=users -- <token>).
export const AUDITS = [
  // --- core: gate pre-release ---
  { id: 'identity-migration', file: 'audit-identity-migration.mjs', category: 'core', timeoutMin: 4 },
  { id: 'download', file: 'audit-download.mjs', category: 'core', timeoutMin: 7 },
  { id: 'ghost-play', file: 'audit-ghost-play.mjs', category: 'core', timeoutMin: 8 },
  { id: 'stations-v2', file: 'audit-stations-v2.mjs', category: 'core', timeoutMin: 8 },
  // --- full: core + lenti ---
  { id: 'stream-lifetime', file: 'audit-stream-lifetime.mjs', category: 'full', timeoutMin: 8 },
  { id: 'station-recycle', file: 'audit-station-recycle.mjs', category: 'full', timeoutMin: 30 },
  // --- manuale: device Android via adb ---
  { id: 'apk-away', file: 'audit-apk-away.mjs', category: 'manuale', timeoutMin: 15, reason: 'device USB/emulatore via adb + rete vera (scenario fuori casa, taglia wifi/data)' },
  { id: 'apk-full', file: 'audit-apk-full.mjs', category: 'manuale', timeoutMin: 15, reason: 'device USB/emulatore via adb (verifica APK completa); informativo (il verdetto selftest non diventa exit code)' },
  { id: 'apk-media', file: 'audit-apk-media.mjs', category: 'manuale', timeoutMin: 10, reason: 'device USB/emulatore via adb (media session nativa, schermo spento, tasti hardware)' },
  { id: 'apk-remote', file: 'audit-apk-remote.mjs', category: 'manuale', timeoutMin: 15, reason: 'device adb + PC reale raggiungibile con --base/--token' },
  // --- manuale: PC reale / token / app già in esecuzione ---
  { id: 'users', file: 'audit-users.mjs', category: 'manuale', timeoutMin: 5, reason: 'server remoto reale su :48484 + token di pairing come argomento' },
  { id: 'users-ui', file: 'audit-users-ui.mjs', category: 'manuale', timeoutMin: 5, reason: 'app già in esecuzione con CDP (cdp-test), profilo reale, cambia profilo attivo' },
  { id: 'spotify', file: 'audit-spotify.mjs', category: 'manuale', timeoutMin: 8, reason: 'profilo reale (nessun user-data-dir isolato) + gusti/rete veri' },
  { id: 'stations', file: 'audit-stations.mjs', category: 'manuale', timeoutMin: 8, reason: 'profilo reale (nessun user-data-dir isolato) + scaletta da rete vera' },
  // --- manuale: rete esterna vera ---
  { id: 'cloud-relay-browser', file: 'audit-cloud-relay-browser.mjs', category: 'manuale', timeoutMin: 10, reason: 'relay cloud deployato (URL come argomento) + stream YouTube vero' },
  { id: 'lyr-translate', file: 'audit-lyr-translate.mjs', category: 'manuale', timeoutMin: 8, reason: 'rete vera LRCLIB + Google Translate (dichiarato manuale nel suo header)' },
  { id: 'covers', file: 'audit-covers.mjs', category: 'manuale', timeoutMin: 8, reason: 'immagini reali da ytimg/googleusercontent + screenshot da ispezionare' },
  { id: 'station-rotation', file: 'audit-station-rotation.mjs', category: 'manuale', timeoutMin: 10, reason: 'DB reale copiato + generazione stazione da rete vera, attesa rigenerazione fino a 120s; informativo (esce sempre 0, misura da leggere)' },
  { id: 'station-gentle', file: 'audit-station-gentle.mjs', category: 'manuale', timeoutMin: 10, reason: 'rete YouTube vera + 3-8min di attesa: verifica end-to-end del percorso gentle (cache stantia, cadenza seriale, cache riscritta); sotto tarpit attivo il breaker blocca per design e il test fallisce — leggere il log prima di concludere' },
  { id: 'offline-boot', file: 'audit-offline-boot.mjs', category: 'manuale', timeoutMin: 8, reason: 'Chrome + ricerca YouTube live; informativo (non esce non-zero a fallimento)' },
  { id: 'parity', file: 'audit-parity.mjs', category: 'manuale', timeoutMin: 10, reason: 'Chrome standalone; la parte pairing/drain richiede PC vero (MH_PC/MH_TOKEN)' },
  // --- manuale: verifica visiva / screenshot da ispezionare a occhio ---
  { id: 'appearance', file: 'audit-appearance.mjs', category: 'manuale', timeoutMin: 8, reason: 'screenshot temi/viewport da ispezionare (profilo isolato, promuovibile dopo validazione nel runner)' },
  { id: 'deep-ux', file: 'audit-deep-ux.mjs', category: 'manuale', timeoutMin: 8, reason: 'screenshot UX da ispezionare (profilo isolato, promuovibile dopo validazione nel runner)' },
  { id: 'loading', file: 'audit-loading.mjs', category: 'manuale', timeoutMin: 10, reason: 'screenshot stati di attesa da ispezionare + attese reali lunghe (chunk lento simulato)' },
  { id: 'responsive', file: 'audit-responsive.mjs', category: 'manuale', timeoutMin: 15, reason: 'screenshot responsive da ispezionare; informativo (non esce non-zero a fallimento)' },
  { id: 'stats-view', file: 'audit-stats-view.mjs', category: 'manuale', timeoutMin: 10, reason: 'screenshot StatsView da ispezionare; informativo (non esce non-zero a fallimento)' },
  { id: 'transitions', file: 'audit-transitions.mjs', category: 'manuale', timeoutMin: 8, reason: 'animazioni/layout da ispezionare; informativo (non esce non-zero a fallimento)' },
  { id: 'visual', file: 'audit-visual.mjs', category: 'manuale', timeoutMin: 15, reason: 'screenshot di ogni schermata da ispezionare uno a uno; informativo (non esce non-zero a fallimento)' },
  // --- manuale: isolati ma non ancora validati nel runner ---
  { id: 'standalone', file: 'audit-standalone.mjs', category: 'manuale', timeoutMin: 8, reason: 'Chrome + build renderer, flusso senza PC; fuori dal gate finché non validato nel runner' },
  { id: 'ux-findings', file: 'audit-ux-findings.mjs', category: 'manuale', timeoutMin: 8, reason: 'profilo isolato ma play di tracce finte può toccare la risoluzione stream; fuori dal gate finché non validato nel runner' },
  { id: 'ux-round2', file: 'audit-ux-round2.mjs', category: 'manuale', timeoutMin: 8, reason: 'profilo isolato, regressione mirata round 2; fuori dal gate finché non validato nel runner' },
];

/**
 * Selezione per il runner: default core, full = core+full, only = id
 * espliciti di QUALSIASI categoria (anche manuale: è il modo per eseguirli).
 * Ritorna { list, unknown } — unknown = id richiesti ma non nel manifest.
 */
export function selectAudits({ full = false, only = null } = {}) {
  if (only?.length) {
    const list = AUDITS.filter((a) => only.includes(a.id));
    const unknown = only.filter((id) => !AUDITS.some((a) => a.id === id));
    return { list, unknown };
  }
  return {
    list: AUDITS.filter((a) => a.category === 'core' || (full && a.category === 'full')),
    unknown: [],
  };
}
