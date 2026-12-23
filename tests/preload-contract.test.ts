import { describe, it, expect, vi } from 'vitest';

// Contratto preload (Fase 1.8): comportamentale, non grep. Si importa il
// preload vero con electron mockato, si chiama ogni funzione esposta e si
// verifica che parli solo canali IPC dichiarati in shared/types.
const h = vi.hoisted(() => ({
  invoked: [] as string[],
  listened: [] as string[],
  exposed: null as Record<string, unknown> | null,
}));
const { invoked, listened } = h;

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (name: string, api: Record<string, unknown>) => {
      if (name !== 'masterhype') throw new Error(`nome esposto inatteso: ${name}`);
      h.exposed = api;
    },
  },
  ipcRenderer: {
    invoke: (channel: string) => { invoked.push(channel); return Promise.resolve(undefined); },
    on: (channel: string) => { listened.push(channel); },
    removeListener: () => {},
  },
  webUtils: { getPathForFile: () => '' },
}));

import '../src/preload/index';
import { IPC } from '../src/shared/types';

describe('preload contract', () => {
  it('ogni funzione esposta invoca/ascolta solo canali IPC dichiarati', () => {
    expect(h.exposed).not.toBeNull();
    const declared = new Set<string>(Object.values(IPC));
    const walk = (obj: Record<string, unknown>, path: string): void => {
      for (const [k, v] of Object.entries(obj)) {
        if (typeof v === 'function') {
          // Argomenti finti: il contratto è il canale, non la logica.
          try { (v as (...a: unknown[]) => unknown)('x', 1, {}, true, []); } catch { /* sync guard ok */ }
        } else if (v && typeof v === 'object') walk(v as Record<string, unknown>, `${path}.${k}`);
      }
    };
    walk(h.exposed!, 'api');
    expect(invoked.length).toBeGreaterThan(50);
    for (const ch of [...invoked, ...listened]) expect(declared.has(ch), `canale non dichiarato: ${ch}`).toBe(true);
    // Nessun canale duplicato tra invoke di funzioni diverse (typo copy-paste)
    const dup = invoked.filter((c, i) => invoked.indexOf(c) !== i);
    expect(dup).toEqual([]);
  });
});
