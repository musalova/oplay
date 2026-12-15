// Verifica Authenticode per aggiornamenti firmati self-signed.
//
// PERCHÉ ESISTE: il verifier stock di electron-updater accetta solo
// Get-AuthenticodeSignature Status === Valid. Un certificato self-signed NON è
// nel Trusted Root delle macchine utente (e non deve esserlo) → lo status è
// sempre UnknownError ("catena termina in una CA non presente nell'elenco
// locale") → OGNI update veniva scaricato (270MB), scartato e riscaricato
// all'infinito: gli aggiornamenti PC non si sono mai potuti installare.
//
// MODELLO DI SICUREZZA (invariato rispetto a upstream, anzi più forte):
// · l'ancora di integrità resta lo sha512 di latest.yml (HTTPS GitHub), che
//   electron-updater verifica SEMPRE comunque — un file manomesso non passa
//   mai indipendentemente dalla firma;
// · con un cert self-signed la validazione della catena non aggiunge nulla:
//   chiunque può emettere un certificato "CN=OPLAY" — fidarsi della catena
//   sarebbe teatro. Quello che conta è che il firmatario sia il NOSTRO cert:
//   per questo si verifica il thumbprint pinnato (nessun altro certificato
//   può riprodurlo senza la chiave privata) oltre al CN;
// · gli status che rifiutiamo (HashMismatch, NotSigned, formato non
//   supportato/incompatibile) indicano manomissione reale del file — quelli
//   sì che contano.
//
// REGOLA: accetta solo se la firma è crittograficamente valida sul contenuto
// (Valid) o fallisce SOLO per la catena di fiducia (UnknownError/NotTrusted),
// il CN del firmatario è tra i publisherNames attesi e il thumbprint è nella
// lista pinnata (se configurata).

import { execFile } from 'node:child_process';
import { parseDn } from 'builder-util-runtime';

// Thumbprint del certificato self-signed CN=OPLAY usato per firmare le release
// (in Cert:\CurrentUser\My della macchina di build, scade 07/12/2031). Se il
// certificato viene rigenerato/sostituito va aggiornata questa lista NELLA
// STESSA release firmata col cert nuovo — altrimenti i client scartano tutto.
// Documentato in AGENTS.md (rotazione certificato di firma).
export const PINNED_SIGNER_THUMBPRINTS: readonly string[] = [
  'DD9F64084779F9E7F80E4B943A211133EEBE53B6',
];

// Status di System.Management.Automation.SignatureStatus (verificati sul
// sistema reale): la firma self-signed integra dà UnknownError, una manomessa
// dà HashMismatch. Solo Valid/UnknownError/NotTrusted hanno la firma
// crittograficamente valida sul contenuto del file.
const STATUS = { Valid: 0, UnknownError: 1, NotSigned: 2, HashMismatch: 3, NotTrusted: 4 } as const;
const CRYPT_OK: ReadonlySet<number> = new Set([STATUS.Valid, STATUS.UnknownError, STATUS.NotTrusted]);

export interface AuthSigData {
  Status?: number;
  StatusMessage?: string;
  SignerCertificate?: { Subject?: string; Thumbprint?: string } | null;
}

// Decisione pura (nessun I/O): null = firma accettata, stringa = motivo del rifiuto.
export function evaluateSignature(data: AuthSigData | null, publisherNames: string[], pinnedThumbprints: readonly string[] = PINNED_SIGNER_THUMBPRINTS): string | null {
  if (!data || typeof data.Status !== 'number') return 'firma illeggibile (Get-AuthenticodeSignature senza esito)';
  const cert = data.SignerCertificate;
  if (!cert?.Subject) return 'installer senza firma digitale';
  if (!CRYPT_OK.has(data.Status)) {
    // HashMismatch = contenuto manomesso dopo la firma; NotSigned/formati non
    // supportati = nessuna firma valida. Lo sha512 li avrebbe comunque
    // bloccati, ma qui il rifiuto è esplicito e diagnosticabile.
    if (data.Status === STATUS.HashMismatch) return 'hash del file non corrisponde alla firma (manomissione)';
    if (data.Status === STATUS.NotSigned) return 'installer non firmato';
    return `firma non valida (status ${data.Status})`;
  }
  // CN/publisher: stessa semantica upstream — una entry che è un DN completo
  // confronta tutte le chiavi, altrimenti basta l'uguaglianza del CN.
  const subject = parseDn(cert.Subject);
  let cnMatch = false;
  for (const name of publisherNames) {
    const dn = parseDn(name);
    if (dn.size) {
      if ([...dn.keys()].every((k) => dn.get(k) === subject.get(k))) { cnMatch = true; break; }
    } else if (name === subject.get('CN')) { cnMatch = true; break; }
  }
  if (!cnMatch) return `firmatario inatteso: ${cert.Subject}`;
  if (pinnedThumbprints.length) {
    const thumb = (cert.Thumbprint ?? '').replace(/\s/g, '').toUpperCase();
    if (!thumb || !pinnedThumbprints.includes(thumb)) return 'certificato firmatario non riconosciuto (thumbprint)';
  }
  return null;
}

// PowerShell come upstream: chcp 65001 per gli accenti, PSModulePath azzerato.
function psExec(command: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'set "PSModulePath=" & chcp 65001 >NUL & powershell.exe',
      ['-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-Command', command],
      { shell: true, timeout: timeoutMs },
      (error, stdout, stderr) => {
        if (error) reject(error);
        else if (stderr) reject(new Error(String(stderr).slice(0, 300)));
        else resolve(stdout);
      },
    );
  });
}

// Firma per electron-updater: (publisherNames, file) → null se accettata,
// stringa col motivo altrimenti. Niente eccezioni verso il chiamante: un
// errore di verifica diventa rifiuto motivato (upstream fa lo stesso).
export async function verifySelfSigned(publisherNames: string[], file: string): Promise<string | null> {
  const escaped = file.replace(/'/g, "''");
  try {
    const out = await psExec(`"Get-AuthenticodeSignature -LiteralPath '${escaped}' | ConvertTo-Json -Compress"`, 20_000);
    let data: AuthSigData | null = null;
    try { data = JSON.parse(out) as AuthSigData; } catch { data = null; }
    return evaluateSignature(data, publisherNames);
  } catch (e) {
    return `verifica firma non eseguibile: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`;
  }
}
