// Republish del payload ffmpeg on-demand — da lanciare quando serve una
// versione nuova di ffmpeg (fix codec/sicurezza, cadenza annuale scarsa).
//
// Prerequisito: scaricare ffmpeg-release-essentials.zip da gyan.dev ed
// estrarre ffmpeg.exe + ffprobe.exe nella stessa cartella di questo script
// (o passare --src <dir>). Lo script:
//   1. comprime i due binari in brotli q11 (.br)
//   2. stampa gli sha256 DEI DECOMPRESSI da pinnare in
//      src/main/services/ffmpegProvision.ts (FFMPEG_TOOLS) — obbligatorio,
//      il client rifiuta payload con hash diverso
//   3. con --upload crea/sostituisce gli asset sulla release tools-ffmpeg-v1
//      (token: GH_TOKEN o GCM come release.mjs)
//
// Dopo il publish: bump del tag in ffmpegProvision.ts NON necessario se la
// release resta tools-ffmpeg-v1 (gli asset vengono sovrascritti) — ma gli
// utenti con ffmpeg già provisionato NON ricevono l'update (by design:
// ffmpeg e' stabile; se servisse forzare, introdurre una versione payload).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { brotliCompressSync, constants } from 'node:zlib';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const srcIdx = process.argv.indexOf('--src');
const srcDir = srcIdx > 0 ? process.argv[srcIdx + 1] : here;
const wantUpload = process.argv.includes('--upload');

const pins = {};
for (const name of ['ffmpeg.exe', 'ffprobe.exe']) {
  const src = join(srcDir, name);
  if (!existsSync(src)) { console.error(`manca ${src} — scarica ffmpeg-release-essentials e estrailo qui`); process.exit(1); }
  const data = readFileSync(src);
  const sha = createHash('sha256').update(data).digest('hex');
  pins[name.replace('.exe', '')] = sha;
  const t0 = Date.now();
  const br = brotliCompressSync(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } });
  writeFileSync(join(here, name + '.br'), br);
  console.log(`${name}.br: ${(br.length / 1024 / 1024).toFixed(1)}MB (sha256 decompresso: ${sha}) in ${((Date.now() - t0) / 1000) | 0}s`);
}

console.log('\n── pinnare in src/main/services/ffmpegProvision.ts ──');
console.log(`ffmpeg:  sha256: '${pins.ffmpeg}'`);
console.log(`ffprobe: sha256: '${pins.ffprobe}'`);

if (wantUpload) {
  // Token cascata identica a release.mjs: GH_TOKEN poi GCM OAuth.
  let token = process.env.GH_TOKEN;
  if (!token) {
    try {
      token = execSync('printf "protocol=https\nhost=github.com\n" | git credential fill', { shell: '/bin/bash' })
        .toString().split('\n').find((l) => l.startsWith('password='))?.slice(9).trim();
    } catch { /* */ }
  }
  if (!token) { console.error('nessun token — upload manuale degli .br sulla release tools-ffmpeg-v1'); process.exit(1); }
  const rel = await (await fetch('https://api.github.com/repos/musalova/oplay/releases/tags/tools-ffmpeg-v1', {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
  })).json();
  if (!rel.id) { console.error('release tools-ffmpeg-v1 non trovata — creala prima'); process.exit(1); }
  for (const a of rel.assets ?? []) {
    await fetch(`https://api.github.com/repos/musalova/oplay/releases/assets/${a.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
  }
  for (const name of ['ffmpeg.exe.br', 'ffprobe.exe.br']) {
    const body = readFileSync(join(here, name));
    const up = await (await fetch(`https://uploads.github.com/repos/musalova/oplay/releases/${rel.id}/assets?name=${name}`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream' }, body,
    })).json();
    console.log(name, '→', up.state ?? up.message ?? 'ERR');
  }
}
