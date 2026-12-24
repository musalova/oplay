// Utilità di test via Chrome DevTools Protocol sull'app Electron in esecuzione
// (avviata con --remote-debugging-port=<porta>). Sopra scripts/cdp.mjs:
// la semantica storica di questo helper è preservata — ev "soft" che
// ritorna 'ERR: ...' su eccezione invece di lanciare, getLogs con
// Log+console error/warning raccolti.
// Porta: env OPLAY_CDP_PORT, arg --cdp-port=<n>, default 9222 (compatibilità
// con la documentazione storica). Uso: node scripts/cdp-test.mjs
import { connectCdp, sleep } from './cdp.mjs';

const argPort = process.argv.find((a) => a.startsWith('--cdp-port='))?.slice(11);
export const cdpPort = Number(argPort ?? process.env.OPLAY_CDP_PORT ?? 9222);
export const cdp = await connectCdp({ port: cdpPort, timeoutMs: 15_000 });

export const ev = (e) => cdp.evSoft(e);
export const enableLogs = () => cdp.enableLogs();
export const getLogs = () => cdp.logs;
export { sleep };
export const close = () => cdp.close();
