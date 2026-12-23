// Guardie pure (niente electron) del server remoto — testabili in vitest.
import { AUDIO_EXTS, DESKTOP_ONLY_SETTINGS, SECRET_SETTINGS } from '../shared/types';

export { DESKTOP_ONLY_SETTINGS, SECRET_SETTINGS };

// Le liste DESKTOP_ONLY_SETTINGS/SECRET_SETTINGS vivono in shared/types
// (fonte unica col renderer). updateUrl da remoto = il PC installerebbe un
// EXE arbitrario; currentUser aggirerebbe users:setCurrent; token/porta/
// server staccherebbero gli altri dispositivi; libraryDir farebbe scrivere
// file ovunque; le credenziali account si impostano solo dal desktop.

// Placeholder mostrato al posto del segreto: la UI salva i campi così come li
// riceve → in scrittura va strippato o sovrascriverebbe il segreto vero.
export const REDACTED = '••••••••';

// Copia delle Settings per un chiamante remoto (qualsiasi livello: anche un
// telefono autenticato col codice admin non deve ritrovarselo in localStorage).
export function redactRemoteSettings(s: unknown): unknown {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return s;
  const out: Record<string, unknown> = { ...(s as Record<string, unknown>) };
  for (const k of SECRET_SETTINGS) if (typeof out[k] === 'string' && out[k]) out[k] = REDACTED;
  return out;
}

export function sanitizeRemoteSettings(patch: unknown): Record<string, unknown> {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return {};
  const out: Record<string, unknown> = { ...(patch as Record<string, unknown>) };
  for (const k of DESKTOP_ONLY_SETTINGS) delete out[k];
  // Segreti mai scrivibili da remoto, placeholder o valore vero che sia:
  // un device pairato non sostituisce refresh token/chiavi dell'account.
  for (const k of SECRET_SETTINGS) delete out[k];
  return out;
}

// Nome file di un upload dal telefono: solo il basename, estensione audio
// ammessa (AUDIO_EXTS condiviso con l'import — un'ext accettata qui DEVE
// essere importabile o l'upload viene scartato a 0 dopo il trasferimento),
// caratteri riservati di Windows rimossi. null = rifiutato.
export function safeUploadName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const base = raw.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex -- i caratteri di controllo sono proprio ciò che va tolto dai nomi file
  const clean = base.replace(/[<>:"|?*\x00-\x1f]/g, '').replace(/^\.+/, '').trim().slice(0, 150);
  const lower = clean.toLowerCase();
  return clean && AUDIO_EXTS.some((e) => lower.endsWith(e)) ? clean : null;
}
