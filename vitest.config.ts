import { defineConfig } from 'vitest/config';

// Coverage (Fase 1.7): soglie informative sul codice testabile in Node
// (main + shared). Il renderer React non è coperto da questa suite: includerlo
// abbasserebbe il numero senza dire nulla. Soglie sotto i valori misurati
// (2026-12-23: lines ~46, statements ~42, branches ~41, functions ~37) per
// segnalare regressioni grosse senza rendere la CI fragile.
export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/main/**', 'src/shared/**'],
      reporter: ['text-summary'],
      thresholds: { lines: 40, statements: 38, branches: 35, functions: 32 },
    },
  },
});
