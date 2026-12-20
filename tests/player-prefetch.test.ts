import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const rd = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

describe('prefetch e riparazione stream', () => {
  it('il prefetch usa pickNextIndex anche in shuffle', () => {
    const bar = rd('../src/renderer/src/components/PlayerBar.tsx');
    expect(bar).toContain('const ni = pickNextIndex(player)');
    expect(bar).not.toContain('player.queue[player.queueIndex + 1]');
  });
  it('in autonomo usa un prefetch economico a client singolo e budget basso', () => {
    const direct = rd('../src/renderer/src/direct.ts');
    expect(direct).toContain('prefetchDirectStream');
    expect(direct).toContain('Date.now() + 8_000, 1');
  });
  it('il budget di riparazione è a livelli e si resetta al cambio rete', () => {
    const bar = rd('../src/renderer/src/components/PlayerBar.tsx');
    // La logica di budget vive nel modulo puro healBudget (testata in
    // heal-budget.test.ts): qui si blocca il wiring — decisione consultata,
    // reset al cambio rete, ripresa posizione e attesa offline.
    expect(bar).toContain('healAllowance');
    expect(bar).toContain("window.addEventListener('online', resetHeal)");
    expect(bar).toContain('healPos');
    expect(bar).toContain('armOnlineResume');
  });
});
