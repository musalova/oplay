// Link pubblici di download condivisi dall'app (Impostazioni → Condividi OPLAY).
// Derivano dal relay cloud cucito a build: /dl/* sono redirect 302 del Worker
// verso gli asset GitHub Releases, quindi restano stabili tra una release e
// l'altra (l'installer Windows ha la versione nel nome file e cambierebbe).
// /download è l'hub con i tre bottoni e la guida illustrata passo-passo.
export interface ShareLinks {
  hub: string;
  android: string;
  windows: string;
  webapp: string;
  guida: string;
}

export function shareLinks(relayBase: string): ShareLinks {
  const b = relayBase.trim().replace(/\/+$/, '');
  return {
    hub: `${b}/download`,
    android: `${b}/dl/android`,
    windows: `${b}/dl/windows`,
    webapp: `${b}/`,
    guida: `${b}/guida`,
  };
}
