// ============================================================================
// Migrazione identità MasterHype → OPLAY — logica PURA, testabile offline.
// L'esecuzione (rename vere, SQL) vive in settings.ts e index.ts; qui solo le
// decisioni, così i casi limite sono coperti da vitest senza toccare il disco.
// ============================================================================

export interface LibFsFacts {
  legacyExists: boolean;
  freshExists: boolean;
  freshEmpty: boolean; // rilevante solo se freshExists
}

export type LibPlan =
  | { action: 'migrate' }                       // rinomina legacy→fresh + rewrite DB
  | { action: 'migrate-clean-fresh' }           // fresh esiste ma è vuota: rmdir, poi come sopra
  | { action: 'stay-legacy' }                   // impossibile migrare: fissa il vecchio percorso
  | { action: 'none' };                         // niente da fare (default nuovo o già migrato)

// Decide cosa fare con la cartella musica al primo avvio OPLAY.
//   savedDir:  libraryDir com'era scritta in settings.json (undefined = mai
//              personalizzata — il default dell'epoca valeva in memoria)
//   freshDir:  il default corrente (Musica\OPLAY)
//   legacyDir: il default storico (Musica\MasterHype)
// Regole:
//   · chi ha personalizzato la cartella la tiene, sempre;
//   · migrare solo se la musica è davvero nella vecchia (legacyExists) e la
//     nuova non è già in uso;
//   · entrambe presenti: se la nuova è vuota (creata dal mkdir di un avvio
//     intermedio) si rimuove e si migra pulito; se ha contenuto la migrazione
//     è già avvenuta — la vecchia resta all'utente, niente unioni automatiche.
export function planLibraryMigration(
  savedDir: string | undefined,
  freshDir: string,
  legacyDir: string,
  fsFacts: LibFsFacts,
): LibPlan {
  const customized = typeof savedDir === 'string' && savedDir !== legacyDir && savedDir !== freshDir;
  if (customized) return { action: 'none' };
  const { legacyExists, freshExists, freshEmpty } = fsFacts;
  if (!legacyExists) return { action: 'none' };          // mai avuto musica lì / già migrato
  if (!freshExists) return { action: 'migrate' };
  if (freshEmpty) return { action: 'migrate-clean-fresh' };
  return { action: 'none' };                              // fresh popolata = post-migrazione
}

// Rewrite di un path assoluto sotto un prefisso, tollerante a caso/separatori
// (Windows): preserva il resto del path originale dopo il prefisso.
// Ritorna undefined se il path non sta sotto `from`.
export function rewritePathUnder(p: string, from: string, to: string): string | undefined {
  const normLow = (s: string) => s.replace(/\//g, '\\').toLowerCase();
  const pL = normLow(p);
  const fromL = normLow(from);
  if (pL !== fromL && !pL.startsWith(fromL + '\\')) return undefined;
  return to + p.slice(from.length);
}
