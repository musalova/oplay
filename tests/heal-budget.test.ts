import { describe, expect, it } from 'vitest';
import { healAllowance, HEAL_GENEROUS_MAX, HEAL_STRICT_TTL_MS, HEAL_WINDOW_MS, type HealRec } from '../src/renderer/src/healBudget';

const H = 3600_000;
const rec = (heals: number[] = [], strictAt = 0): HealRec => ({ heals, strictAt });

describe('healBudget — budget riparazione stream a livelli', () => {
  it('brano mai partito: prima riparazione consentita', () => {
    const d = healAllowance(undefined, 0, 1000);
    expect(d.ok).toBe(true);
    expect(d.next.strictAt).toBe(1000);
  });

  it('brano mai partito: seconda riparazione entro 6h negata (stream difettoso, insistere è inutile)', () => {
    const d1 = healAllowance(undefined, 5, 1000);
    const d2 = healAllowance(d1.next, 8, 1000 + 60_000);
    expect(d2.ok).toBe(false);
  });

  it('brano mai partito: dopo 6h si riprova (magari lo stream nel frattempo è tornato)', () => {
    const d1 = healAllowance(undefined, 0, 1000);
    const d2 = healAllowance(d1.next, 0, 1000 + HEAL_STRICT_TTL_MS + 1);
    expect(d2.ok).toBe(true);
  });

  it('brano che aveva suonato ≥30s: fino a 3 riparazioni in 1h (colpa della rete, non dello stream)', () => {
    let r: HealRec | undefined;
    const t0 = 1_000_000;
    for (let i = 0; i < HEAL_GENEROUS_MAX; i++) {
      const d = healAllowance(r, 45, t0 + i * 60_000);
      expect(d.ok).toBe(true);
      r = d.next;
    }
    const denied = healAllowance(r, 45, t0 + HEAL_GENEROUS_MAX * 60_000);
    expect(denied.ok).toBe(false);
  });

  it('la finestra generosa è rolling: dopo 1h le riparazioni vecchie non contano più', () => {
    let r: HealRec | undefined;
    const t0 = 1_000_000;
    for (let i = 0; i < HEAL_GENEROUS_MAX; i++) r = healAllowance(r, 60, t0 + i * 1000).next;
    const d = healAllowance(r, 60, t0 + HEAL_WINDOW_MS + 1);
    expect(d.ok).toBe(true);
  });

  it('strictAt oltre 6h non blocca più; le heals fuori finestra vengono potate', () => {
    const t0 = 10_000_000;
    const r = rec([t0 - 8 * H, t0 - 7 * H], t0 - HEAL_STRICT_TTL_MS - 1);
    const d = healAllowance(r, 0, t0);
    expect(d.ok).toBe(true);
    expect(d.next.heals.every((t) => t0 - t < HEAL_WINDOW_MS)).toBe(true);
    expect(d.next.heals).toHaveLength(1); // solo quella appena registrata
  });

  it('un brano strict poi suonato tanto usa il tier generoso (la prova cambia la diagnosi)', () => {
    const d1 = healAllowance(undefined, 2, 1000); // muore presto: strict
    expect(d1.ok).toBe(true);
    // riparte, suona 40s, muore di nuovo a metà: ora è generoso — le heals
    // nella finestra contano, ma strictAt non blocca questo tier
    const d2 = healAllowance(d1.next, 40, 2000);
    expect(d2.ok).toBe(true);
    const d3 = healAllowance(d2.next, 40, 3000);
    expect(d3.ok).toBe(true);
    const d4 = healAllowance(d3.next, 40, 4000);
    expect(d4.ok).toBe(false); // 3 nella finestra rolling: basta, la rete è proprio giù
  });
});
