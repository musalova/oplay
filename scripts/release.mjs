// Release completa: APK (versionCode +1) → EXE (con l'APK dentro) → cartella
// feed pronta da pubblicare sul server degli aggiornamenti.
//
//   npm run release                 → release/feed/
//   MH_FEED_DIR=Z:\mh npm run release → copia anche in una cartella (share di
//                                       rete, cartella sincronizzata, mount del server)
//
// Il feed contiene esattamente ciò che serve all'auto-aggiornamento:
//   latest.yml + OPLAY-Setup-X.Y.Z.exe (+ .blockmap)  → EXE (electron-updater)
//   app-update.json + OPLAY-Android.apk               → telefoni (fuori casa / senza PC)
// Ordine di upload consigliato: prima exe/apk, POI latest.yml/app-update.json
// (i manifest per ultimi: nessun client vede una versione i cui file mancano).
import { spawnSync } from 'child_process';
import { existsSync, mkdirSync, copyFileSync, readFileSync, rmSync, statSync, readdirSync, unlinkSync } from 'fs';
import { join } from 'path';

const root = join(import.meta.dirname, '..');
const run = (cmd, args) => {
  console.log('\n>', cmd, args.join(' '));
  const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', shell: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '' } });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const whatsNew = JSON.parse(readFileSync(join(root, 'src', 'shared', 'whatsnew.json'), 'utf8'));
const skipApk = process.argv.includes('--skip-apk');
// --publish-only: salta le build, ripubblica su GitHub il feed già prodotto
// (es. primo upload dopo aver cablato DEFAULT_UPDATE_FEED, o retry del publish).
const publishOnly = process.argv.includes('--publish-only');

if (!publishOnly) {
  if (!skipApk) run('node', ['scripts/build-android.mjs']); // include `npm run build`
  else run('npm', ['run', 'build']);
  if (!existsSync(join(root, 'build', 'apk', 'OPLAY-Android.apk'))) {
    console.error('APK mancante in build/apk: l\'installer non potrebbe aggiornare i telefoni. Esegui senza --skip-apk.');
    process.exit(1);
  }
  run('npx', ['electron-builder', '--win', '--publish', 'never']);
}

const rel = join(root, 'release');
const setup = `OPLAY-Setup-${pkg.version}.exe`;
const files = [
  [join(rel, setup), setup],
  [join(rel, `${setup}.blockmap`), `${setup}.blockmap`],
  [join(rel, 'latest.yml'), 'latest.yml'],
  [join(root, 'build', 'apk', 'OPLAY-Android.apk'), 'OPLAY-Android.apk'],
  [join(root, 'build', 'apk', 'app-update.json'), 'app-update.json'],
];
for (const [src] of files) if (!existsSync(src)) { console.error('File di release mancante:', src); process.exit(1); }

const publish = (dir) => {
  mkdirSync(dir, { recursive: true });
  // Binari prima, manifest per ultimi (vedi sopra)
  const isManifest = (n) => /\.(yml|json)$/.test(n);
  for (const [src, name] of [...files.filter((f) => !isManifest(f[1])), ...files.filter((f) => isManifest(f[1]))]) copyFileSync(src, join(dir, name));
};

const feed = join(rel, 'feed');
rmSync(feed, { recursive: true, force: true }); // cartella generata da questo script
publish(feed);
if (process.env.MH_FEED_DIR) { publish(process.env.MH_FEED_DIR); console.log('Copiato anche in', process.env.MH_FEED_DIR); }

const apk = JSON.parse(readFileSync(join(feed, 'app-update.json'), 'utf8'));
console.log(`\nRelease ${pkg.version} pronta in ${feed}`);
for (const [, name] of files) console.log(`  ${name.padEnd(36)} ${(statSync(join(feed, name)).size / 1e6).toFixed(1)} MB`);
console.log(`APK build ${apk.versionCode} (${apk.versionName})`);

// ---- Publish su GitHub Releases (feed pubblico di DEFAULT_UPDATE_FEED) ----
// GH_TOKEN = PAT (fine-grained, Contents: Read&Write sul repo). In assenza o
// con scope insufficiente si ripiega sul token OAuth di Git Credential Manager
// (quello che fa funzionare `git push`: scope `repo` = Contents:RW) — si
// provano tutti i candidati in ordine, il fallimento di uno non ferma l'altro
// (una release già creata viene solo ri-aggiornata). La release vX.Y.Z ospita
// i 5 file del feed come asset: /releases/latest/download/<file> li serve
// sempre dalla release più recente. Il repo DEVE essere pubblico.
const GH_REPO = process.env.GH_REPO || 'musalova/oplay';
let TOKEN = '';
// Candidati nell'ordine: GH_TOKEN (PAT dedicata, se serve Contents:RW) poi il
// token OAuth di Git Credential Manager (quello di `git push`: scope repo =
// Contents:RW). permissions.push su /repos riflette l'UTENTE, non lo scope del
// token — quindi si provano davvero tutti, il 403 di uno non ferma l'altro.
function ghCandidates() {
  const out = [];
  if (process.env.GH_TOKEN) out.push(['GH_TOKEN', process.env.GH_TOKEN]);
  try {
    const r = spawnSync('git', ['credential', 'fill'], { input: 'protocol=https\nhost=github.com\n\n', encoding: 'utf8' });
    const t = /^password=(.+)$/m.exec(r.stdout ?? '')?.[1]?.trim();
    if (t && t !== process.env.GH_TOKEN) out.push(['Git Credential Manager', t]);
  } catch { /* niente credential helper */ }
  return out;
}
async function gh(path, opts = {}) {
  const res = await fetch(`https://api.github.com/repos/${GH_REPO}${path}`, {
    ...opts,
    headers: { Authorization: `Bearer ${TOKEN}`, 'X-GitHub-Api-Version': '2022-11-28', ...(opts.headers || {}) },
  });
  if (!res.ok && res.status !== 404) throw new Error(`GitHub ${opts.method ?? 'GET'} ${path}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res;
}
async function publishGithub() {
  const tag = `v${pkg.version}`;
  const notes = (whatsNew[pkg.version] ?? []).map((b) => `• ${b}`).join('\n');
  let relRes = await gh(`/releases/tags/${tag}`);
  let release = relRes.ok ? await relRes.json() : null;
  if (!release) {
    console.log(`\n> GitHub: creo la release ${tag}`);
    release = await (await gh('/releases', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tag_name: tag, name: `OPLAY ${pkg.version}`, body: notes }),
    })).json();
    if (!release?.id) throw new Error(`creazione release fallita: ${JSON.stringify(release).slice(0, 300)}`);
  } else {
    console.log(`\n> GitHub: release ${tag} esiste — aggiorno gli asset`);
    const assets = (await (await gh(`/releases/${release.id}/assets?per_page=100`)).json()) ?? [];
    for (const a of assets) {
      if (files.some(([, n]) => n === a.name)) await gh(`/releases/assets/${a.id}`, { method: 'DELETE' });
    }
  }
  const up = release.upload_url.replace(/\{[^}]*\}/, '');
  for (const [src, name] of files) {
    console.log(`> upload ${name}`);
    // fetch/undici bufferizza il body in RAM e ha bodyTimeout ~300s: su un exe
    // da ~250MB l'upload muore a meta' ("fetch failed"). Sopra i 64MB si passa
    // a curl: stream da disco, niente timeout, retry nativo.
    if (statSync(src).size > 64 * 1e6) {
      const r = spawnSync('curl', ['-sfS', '--retry', '3', '--retry-all-errors', '-X', 'POST',
        '-H', `Authorization: Bearer ${TOKEN}`, '-H', 'Content-Type: application/octet-stream',
        '--data-binary', `@${src}`, `${up}?name=${encodeURIComponent(name)}`], { stdio: ['ignore', 'ignore', 'inherit'] });
      if (r.status !== 0) throw new Error(`upload ${name}: curl exit ${r.status}`);
      continue;
    }
    const r = await fetch(`${up}?name=${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(statSync(src).size),
      },
      body: readFileSync(src),
    });
    if (!r.ok) throw new Error(`upload ${name}: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  }
  console.log(`Release pubblicata: https://github.com/${GH_REPO}/releases/tag/${tag}`);
}
const cands = ghCandidates();
if (cands.length) {
  let done = false;
  for (const [label, tok] of cands) {
    TOKEN = tok;
    try { await publishGithub(); done = true; break; }
    catch (e) {
      // 403/404 qui quasi sempre = PAT senza Contents:Write: la cascata è by
      // design, quindi è una nota e non un errore — l'errore resta solo per i
      // fallimenti veri (rete, upload, 5xx) o se falliscono TUTTI i token.
      const noWrite = /HTTP 40[34]/.test(e.message);
      if (noWrite && cands.length > 1) {
        console.log(`> ${label}: senza permesso Contents:Write sul repo — passo al token successivo`);
        if (label === 'GH_TOKEN') console.log('  per riabilitare la PAT: github.com/settings/tokens → fine-grained → Repository permissions → Contents: Read and write');
      } else {
        console.error(`!! Publish GitHub fallito con ${label}:`, e.message);
      }
    }
  }
  if (!done) console.error('\n!! Publish GitHub fallito con tutti i token — il feed locale resta valido:', join(feed));
} else {
  console.log('\nPublish GitHub saltato: nessun token (GH_TOKEN o Git Credential Manager) — GH_REPO=' + GH_REPO);
}

// ---- Retention release/: gli installer versionati sono tutti su GitHub
// Releases, le copie locali sono solo artefatti di build. Senza pruning la
// cartella cresceva ~270MB a release (arrivata a 19GB). Tieni le 2 versioni
// più recenti (corrente + rollback), elimina il resto.
{
  const KEEP_VERSIONS = 2;
  const vers = new Map(); // version → [file]
  for (const f of readdirSync(rel)) {
    const m = /^(?:OPLAY|MasterHype)-Setup-(\d+\.\d+\.\d+)\.exe(?:\.blockmap)?$/.exec(f);
    if (!m) continue;
    if (!vers.has(m[1])) vers.set(m[1], []);
    vers.get(m[1]).push(f);
  }
  const byVer = [...vers.keys()].sort((a, b) => {
    const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
    for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pb[i] - pa[i];
    return 0;
  });
  const stale = byVer.slice(KEEP_VERSIONS);
  let freed = 0;
  for (const v of stale) for (const f of vers.get(v)) {
    freed += statSync(join(rel, f)).size;
    unlinkSync(join(rel, f));
  }
  if (stale.length) console.log(`\nRetention release/: eliminate ${stale.length} versioni obsolete (${stale.join(', ')}), recuperati ${(freed / 1e6).toFixed(0)} MB`);
}
