// Runner unificato degli audit end-to-end CDP — la rete di sicurezza che ha
// trovato ogni bug reale di produzione (freeze, riciclo stazioni, download).
// I test unitari testano le parti; questi testano il SISTEMA su build reale.
// Il manifest completo (tutti gli audit-*.mjs, categorie e motivi) è in
// scripts/audits-manifest.mjs — fonte unica, verificata da
// tests/audit-manifest.test.ts (niente audit orfani silenziosi).
//
// Uso:
//   npm run audit          — core set (pre-release gate, ~10min)
//   npm run audit:full     — core + lenti (stream realtime, riciclo multi-rigenerazione)
//   node scripts/run-audits.mjs --list             — manifest con categorie/motivi
//   node scripts/run-audits.mjs --only=download,ghost-play
//   node scripts/run-audits.mjs --only=users -- <token>   — anche audit manuali,
//                                 argomenti extra dopo `--` passati all'audit
//   node scripts/run-audits.mjs --no-build
//
// Contratto: ogni audit DEVE uscire non-zero a fallimento (gli audit manuali
// dichiarati "informativi" nel manifest fanno eccezione nota: vanno letti).
// Se out/ è più vecchio di src/ il build parte in automatico (mai auditare
// build stantie — falsi verdi storici). Esecuzione SEQUENZIALE: gli audit
// copiano il DB di produzione e ora usano porte CDP dinamiche, ma due
// Electron insieme falserebbero i timing di riproduzione.
// Log completi in %TEMP%/oplay-audit-logs/.
import { spawn, spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { statSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { AUDITS, selectAudits } from './audits-manifest.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const dashDash = argv.indexOf('--');
const args = dashDash >= 0 ? argv.slice(0, dashDash) : argv;
const extraArgs = dashDash >= 0 ? argv.slice(dashDash + 1) : [];
const only = args.find((a) => a.startsWith('--only='))?.slice(7).split(',').filter(Boolean);
const wantFull = args.includes('--full');
const noBuild = args.includes('--no-build');

if (args.includes('--list')) {
  for (const category of ['core', 'full', 'manuale']) {
    const rows = AUDITS.filter((a) => a.category === category);
    console.log(`\n${category.toUpperCase()} (${rows.length})`);
    for (const a of rows) {
      console.log(`  ${a.id.padEnd(22)} ${a.file.padEnd(34)} timeout ${a.timeoutMin}min${a.reason ? ` — ${a.reason}` : ''}`);
    }
  }
  console.log('\ncore = npm run audit · full = npm run audit:full · manuale = --only=<id> [-- argomenti]');
  process.exit(0);
}

const { list, unknown } = selectAudits({ full: wantFull, only });
if (unknown.length) {
  console.error(`audit sconosciuti: ${unknown.join(', ')} — vedi --list`);
  process.exit(1);
}
if (!list.length) { console.error('nessun audit selezionato'); process.exit(1); }

// Freshness: il file sorgente più recente vs il bundle main.
function newestMtime(dir) {
  let max = 0;
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else { const m = statSync(p).mtimeMs; if (m > max) max = m; }
    }
  };
  walk(dir);
  return max;
}

const outMain = join(root, 'out', 'main', 'index.js');
let needBuild = noBuild ? false : true;
try {
  const outMtime = statSync(outMain).mtimeMs;
  const srcMtime = newestMtime(join(root, 'src'));
  needBuild = needBuild && srcMtime > outMtime;
  if (!needBuild) console.log('build fresco — salto la ricompilazione');
} catch { needBuild = !noBuild; }

if (needBuild) {
  console.log('build stantio o assente — npm run build…');
  const b = spawnSync('npm', ['run', 'build'], { cwd: root, shell: true, stdio: 'inherit' });
  if (b.status !== 0) { console.error('BUILD FALLITO — audit abortiti'); process.exit(1); }
}

const logDir = join(tmpdir(), 'oplay-audit-logs');
mkdirSync(logDir, { recursive: true });
console.log(`\n${list.length} audit in sequenza${wantFull && !only ? ' (FULL)' : ''} — log in ${logDir}\n`);

const results = [];
for (const a of list) {
  const t0 = Date.now();
  process.stdout.write(`▶ ${a.id}… `);
  const logPath = join(logDir, `${a.id}.log`);
  let out = '';
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE; // undefined diventerebbe la stringa "undefined" — truthy per Electron
  const child = spawn(process.execPath, [join(root, 'scripts', a.file), ...extraArgs], { cwd: root, env });
  child.stdout.on('data', (d) => { out += String(d); });
  child.stderr.on('data', (d) => { out += String(d); });
  const deadline = a.timeoutMin * 60_000;
  const code = await new Promise((res) => {
    const killer = setTimeout(() => { child.kill('SIGKILL'); res('TIMEOUT'); }, deadline);
    child.on('exit', (c) => { clearTimeout(killer); res(c ?? -1); });
    child.on('error', () => { clearTimeout(killer); res(-1); });
  });
  const secs = Math.round((Date.now() - t0) / 1000);
  writeFileSync(logPath, out);
  const pass = code === 0;
  results.push({ ...a, pass, secs, code });
  console.log(`${pass ? 'PASS' : 'FAIL'} (${secs}s)${pass ? '' : ` — vedi ${logPath}`}`);
}

console.log('\n══ RIEPILOGO AUDIT ══');
for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.id.padEnd(22)} ${r.secs}s${r.pass ? '' : `  (exit ${r.code})`}`);
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} audit passati in ${Math.round(results.reduce((s, r) => s + r.secs, 0) / 60)}min`);
if (failed.length) {
  console.log(`falliti: ${failed.map((r) => r.id).join(', ')} — log in ${logDir}`);
  process.exit(1);
}
