// Auto-update dei binari esterni (yt-dlp): YouTube cambia spesso e yt-dlp
// pubblica fix quasi ogni settimana. Invece di richiedere una nuova release
// dell'app, scarichiamo l'ultimo yt-dlp.exe ufficiale in userData/bin e lo
// preferiamo a quello bundled. Check throttled a 1 volta/giorno.

import { app } from 'electron';
import { join } from 'path';
import { mkdirSync, readFileSync, renameSync, createWriteStream, unlinkSync } from 'fs';
import { execFile } from 'child_process';
import { createHash } from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { ytDlpPath } from './downloader';
import { getSettings } from '../settings';
import { writeFileAtomic } from '../fsAtomic';
import { report } from './telemetry';

const userBinDir = () => join(app.getPath('userData'), 'bin');
const localYtDlp = () => join(userBinDir(), 'yt-dlp.exe');
const stateFile = () => join(userBinDir(), 'update-state.json');

interface UpdState { checkedAt: number; version?: string }
const loadState = (): UpdState => {
  try { return JSON.parse(readFileSync(stateFile(), 'utf-8')) as UpdState; } catch { return { checkedAt: 0 }; }
};
const saveState = (s: UpdState) => {
  try { mkdirSync(userBinDir(), { recursive: true }); writeFileAtomic(stateFile(), JSON.stringify(s)); } catch { /* */ }
};

function currentVersion(): Promise<string> {
  return new Promise((res) => {
    execFile(ytDlpPath(), ['--version'], { windowsHide: true, timeout: 15000 },
      (e, so) => res(e ? '' : so.trim()));
  });
}

async function fetchLatestTag(): Promise<{ tag: string; url: string; sumsUrl?: string } | null> {
  try {
    const r = await fetch('https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest', {
      headers: { 'User-Agent': 'OPLAY/1.0', Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) return null;
    const j = (await r.json()) as { tag_name?: string; assets?: { name: string; browser_download_url: string }[] };
    const asset = (j.assets ?? []).find((a) => a.name === 'yt-dlp.exe');
    if (!j.tag_name || !asset) return null;
    const sums = (j.assets ?? []).find((a) => a.name === 'SHA2-256SUMS');
    return { tag: j.tag_name, url: asset.browser_download_url, sumsUrl: sums?.browser_download_url };
  } catch { return null; }
}

// SHA2-256SUMS della release: righe "<hash>  <file>" (a volte "*file").
// Ritorna l'hash atteso per yt-dlp.exe — null se il file non c'è/è invalido.
async function expectedSha256(sumsUrl: string): Promise<string | null> {
  try {
    const r = await fetch(sumsUrl, { signal: AbortSignal.timeout(15000) });
    if (!r.ok) return null;
    const txt = await r.text();
    for (const line of txt.split('\n')) {
      const m = line.trim().match(/^([0-9a-f]{64})\s+\*?(\S+)$/i);
      if (m && m[2] === 'yt-dlp.exe') return m[1].toLowerCase();
    }
    return null;
  } catch { return null; }
}

// Lanciata all'avvio: controlla max 1 volta al giorno, scarica in .tmp + rename atomico.
// Mai bloccante, mai fatale — gli errori finiscono solo in telemetria.
export async function maybeUpdateYtDlp(): Promise<void> {
  try {
    if (!getSettings().autoUpdateTools) return;
    // Ripulisci il binario vecchio spostato dal rename robusto: a boot il
    // processo che lo teneva locked non esiste più — cancellazione sicura.
    try { unlinkSync(localYtDlp() + '.old'); } catch { /* assente o ancora locked: al prossimo giro */ }
    const st = loadState();
    if (Date.now() - st.checkedAt < 24 * 3600_000) return;
    // Marcatore ottimistico a -20h: il gate chiede 24h trascorse, quindi un
    // fallimento a metà giro (EPERM sul rename — osservato in produzione,
    // rete giù) riprova dopo ~4h invece di scontare un giorno intero.
    // Il successo riscrive le 24h piene a fine giro.
    saveState({ ...st, checkedAt: Date.now() - 20 * 3600_000 });

    const latest = await fetchLatestTag();
    if (!latest) return;
    const cur = await currentVersion();
    if (cur === latest.tag) { saveState({ checkedAt: Date.now(), version: cur }); return; }

    // Integrità: l'hash pubblicato in SHA2-256SUMS lega l'exe a CIÒ CHE LA
    // RELEASE DICHIARA — copre download corrotto/MITM sul CDN, non un account
    // GitHub compromesso (che righerebbe anche le somme: servirebbe la firma
    // GPG, fuori scope senza keyring). Senza somme pubblicate → non si aggiorna.
    // Il file delle somme è minuscolo: si verifica PRIMA del download da 15MB.
    if (!latest.sumsUrl) throw new Error('SHA2-256SUMS assente nella release — update saltato');
    const want = await expectedSha256(latest.sumsUrl);
    if (!want) throw new Error('hash yt-dlp.exe non trovato in SHA2-256SUMS');

    const tmp = join(userBinDir(), 'yt-dlp.exe.tmp');
    try {
      const res = await fetch(latest.url, { signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`download ${res.status}`);
      if (!res.body) throw new Error('download senza corpo');
      // Stream su .tmp (mai ~15MB in RAM): l'hash si calcola sui chunk in
      // transito e il rename avviene solo DOPO la verifica — un .tmp
      // troncato o avvelenato non diventa mai yt-dlp.exe.
      const hash = createHash('sha256');
      let size = 0;
      const tap = new Transform({
        transform(chunk: Uint8Array, _enc, cb) { size += chunk.length; hash.update(chunk); cb(null, chunk); },
      });
      await pipeline(Readable.fromWeb(res.body as unknown as ReadableStream), tap, createWriteStream(tmp));
      if (size < 1_000_000) throw new Error('download troncato');
      const got = hash.digest('hex');
      if (got !== want) throw new Error(`hash yt-dlp.exe non corrisponde (${got.slice(0, 12)}… ≠ ${want.slice(0, 12)}…)`);
      // EPERM misurato in produzione: un yt-dlp in esecuzione (risoluzione
      // stream in corso) non può essere sovrascritto su Windows — ma può
      // essere rinominato. Si sposta il vecchio in .old e si installa il
      // nuovo; l'.old resta finché il processo non muore (ripulito al boot
      // successivo, quando nessun handle lo tiene più).
      try {
        renameSync(tmp, localYtDlp());
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EPERM') throw e;
        try { renameSync(localYtDlp(), localYtDlp() + '.old'); } catch { /* assente: tanto meglio */ }
        renameSync(tmp, localYtDlp());
      }
    } catch (e) {
      try { unlinkSync(tmp); } catch { /* tmp assente o già rinominato */ }
      throw e;
    }
    saveState({ checkedAt: Date.now(), version: latest.tag });
    report('generic', { message: `yt-dlp aggiornato: ${cur || '?'} → ${latest.tag}` });
  } catch (e) {
    report('generic', { message: `auto-update yt-dlp fallito: ${e instanceof Error ? e.message : e}` });
  }
}
