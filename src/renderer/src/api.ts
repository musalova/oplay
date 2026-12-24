import type { MasterHypeApi } from '../../preload/index';
import { remoteApi } from './remoteApi';
import { exposeDebugGlobal } from './debugGlobals';

declare global {
  interface Window {
    masterhype?: MasterHypeApi; // assente su telefono/browser → client remoto
  }
}

// Punto unico: desktop (preload IPC) o remoto (HTTP verso il PC) — stessa API.
export const api = (): MasterHypeApi => window.masterhype ?? remoteApi;

// Handle per i test CDP, solo col flag debug (debugGlobals.ts)
exposeDebugGlobal('__mhApi', api);

export { isRemote, mediaUrl, hasRemoteConf, testConnection, saveRemoteConf, clearRemoteConf, fetchProfiles, myUserId } from './remote';
