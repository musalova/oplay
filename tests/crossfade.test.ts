import { describe, it, expect } from 'vitest';
import { rampVolumes, resolveXfadeIndex } from '../src/renderer/src/crossfade';

// Test comportamentali crossfade/pausa (Fase 1.8/1.9): la rampa è monotona
// e limitata; l'indice di arrivo si ricalcola se la coda cambia a metà
// dissolvenza, e non salta mai su un brano diverso da quello incrociato.
describe('crossfade ramp', () => {
  it('volumi complementari e clampati', () => {
    expect(rampVolumes(0, 0.8, 0.5)).toEqual({ out: 0.8, into: 0 });
    expect(rampVolumes(1, 0.8, 0.5)).toEqual({ out: 0, into: 0.5 });
    const mid = rampVolumes(0.5, 0.8, 0.4);
    expect(mid.out).toBeCloseTo(0.4);
    expect(mid.into).toBeCloseTo(0.2);
    expect(rampVolumes(2, 0.8, 0.5).into).toBe(0.5);
    expect(rampVolumes(-1, 0.8, 0.5).out).toBe(0.8);
  });

  it('indice ricalcolato dopo rimozione dalla coda', () => {
    const q = [{ videoId: 'a' }, { videoId: 'b' }, { videoId: 'c' }];
    expect(resolveXfadeIndex(q, 'c', 2)).toBe(2);
    // 'a' rimosso durante la rampa: c è ora all'indice 1
    expect(resolveXfadeIndex([{ videoId: 'b' }, { videoId: 'c' }], 'c', 2)).toBe(1);
    // brano incrociato rimosso dalla coda: niente salto sul sostituto
    expect(resolveXfadeIndex([{ videoId: 'a' }, { videoId: 'x' }], 'c', 1)).toBe(-1);
  });
});
