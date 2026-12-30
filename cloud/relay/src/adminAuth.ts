// Passkey/WebAuthn dell'operatore per la pagina admin standalone del relay.
// Solo ES256 (P-256), verifica UV obbligatoria, niente librerie: parser CBOR
// minimo per attestationObject/COSE e verifica assertion con WebCrypto.
// La registrazione reale della passkey è un passo di deploy (passkey di
// Ivano sul dominio reale); qui c'è solo la verifica, testata con vettori
// generati in locale. Nessuna protezione simulata: senza credenziale
// registrata gli endpoint passkey rispondono 404 e resta solo il token
// bootstrap operatore (wrangler secret) per la prima registrazione.

import {
  base64UrlDecode, base64UrlEncode, type AdminCredential,
} from './installAuth';

const enc = new TextEncoder();
const dec = new TextDecoder();

// --- CBOR minimo (major type 0-5, simple 7) --------------------------------
type CborValue = number | string | Uint8Array | CborValue[]
  | Map<number | string, CborValue> | boolean | null;

function decodeCbor(bytes: Uint8Array, offset: number): [CborValue, number] | null {
  if (offset >= bytes.length) return null;
  const head = bytes[offset];
  const major = head >> 5;
  const minor = head & 0x1f;
  let pos = offset + 1;
  let arg: number;
  if (minor < 24) arg = minor;
  else if (minor === 24) { if (pos >= bytes.length) return null; arg = bytes[pos++]; }
  else if (minor === 25) {
    if (major === 7) return [null, pos + 2]; // float16: non ci serve
    if (pos + 1 >= bytes.length) return null;
    arg = (bytes[pos] << 8) | bytes[pos + 1]; pos += 2;
  } else if (minor === 26) {
    if (major === 7) return [null, pos + 4];
    if (pos + 3 >= bytes.length) return null;
    arg = bytes[pos] * 2 ** 24 + (bytes[pos + 1] << 16)
      + (bytes[pos + 2] << 8) + bytes[pos + 3];
    pos += 4;
  } else if (minor === 27) {
    if (major === 7) return [null, pos + 8];
    if (pos + 7 >= bytes.length) return null;
    let v = 0;
    for (let i = 0; i < 8; i++) v = v * 256 + bytes[pos + i];
    if (!Number.isSafeInteger(v)) return null;
    arg = v; pos += 8;
  } else return null; // indefinite length non supportato (WebAuthn non lo usa)

  switch (major) {
    case 0: return [arg, pos];
    case 1: return [-1 - arg, pos];
    case 2: {
      if (pos + arg > bytes.length) return null;
      return [bytes.slice(pos, pos + arg), pos + arg];
    }
    case 3: {
      if (pos + arg > bytes.length) return null;
      return [dec.decode(bytes.slice(pos, pos + arg)), pos + arg];
    }
    case 4: {
      const arr: CborValue[] = [];
      for (let i = 0; i < arg; i++) {
        const item = decodeCbor(bytes, pos);
        if (!item) return null;
        arr.push(item[0]); pos = item[1];
      }
      return [arr, pos];
    }
    case 5: {
      const map = new Map<number | string, CborValue>();
      for (let i = 0; i < arg; i++) {
        const k = decodeCbor(bytes, pos);
        if (!k || (typeof k[0] !== 'number' && typeof k[0] !== 'string')) return null;
        const v = decodeCbor(bytes, k[1]);
        if (!v) return null;
        map.set(k[0] as number | string, v[0]); pos = v[1];
      }
      return [map, pos];
    }
    case 7: {
      if (minor === 20) return [false, pos];
      if (minor === 21) return [true, pos];
      if (minor === 22) return [null, pos];
      return null;
    }
    default: return null;
  }
}

interface ClientData {
  type: string;
  challenge: string;
  origin: string;
}

function parseClientData(
  rawB64: string,
  expectedType: string,
  challengeToken: string,
  origin: string,
): Uint8Array | null {
  const raw = base64UrlDecode(rawB64);
  if (!raw || raw.length > 4096) return null;
  let data: ClientData;
  try {
    data = JSON.parse(dec.decode(raw)) as ClientData;
  } catch {
    return null;
  }
  if (data.type !== expectedType || data.origin !== origin) return null;
  // La pagina manda come challenge i byte UTF-8 del token firmato dal
  // Worker: il confronto è sul base64url di quei byte, come da specifica.
  if (data.challenge !== base64UrlEncode(enc.encode(challengeToken))) return null;
  return raw;
}

async function rpIdHashOk(authData: Uint8Array, rpId: string): Promise<boolean> {
  if (authData.length < 37) return false;
  const expected = new Uint8Array(
    await crypto.subtle.digest('SHA-256', enc.encode(rpId)),
  );
  let diff = 0;
  for (let i = 0; i < 32; i++) diff |= authData[i] ^ expected[i];
  return diff === 0;
}

function flagsAndCount(authData: Uint8Array): { flags: number; signCount: number } {
  const signCount = authData[33] * 2 ** 24 + (authData[34] << 16)
    + (authData[35] << 8) + authData[36];
  return { flags: authData[32], signCount };
}

// UP (0x01) + UV (0x04) obbligatori: la pagina admin è protetta forte,
// un semplice touch senza verifica utente non basta.
function userVerified(flags: number): boolean {
  return (flags & 0x01) !== 0 && (flags & 0x04) !== 0;
}

export interface ExpectedCeremony {
  challengeToken: string;
  origin: string;
  rpId: string;
}

export async function parseAttestation(
  attestationObjectB64: string,
  clientDataB64: string,
  expected: ExpectedCeremony,
): Promise<Omit<AdminCredential, 'createdAt'> | null> {
  if (!parseClientData(clientDataB64, 'webauthn.create', expected.challengeToken, expected.origin)) {
    return null;
  }
  const raw = base64UrlDecode(attestationObjectB64);
  if (!raw || raw.length > 16384) return null;
  const decoded = decodeCbor(raw, 0);
  if (!decoded || !(decoded[0] instanceof Map)) return null;
  const authData = decoded[0].get('authData');
  if (!(authData instanceof Uint8Array) || authData.length < 55) return null;
  if (!await rpIdHashOk(authData, expected.rpId)) return null;
  const { flags, signCount } = flagsAndCount(authData);
  if (!userVerified(flags) || (flags & 0x40) === 0) return null; // AT richiesto
  // authData: rpIdHash(32) flags(1) signCount(4) aaguid(16) credIdLen(2)
  // credId(n) COSE public key (CBOR).
  const credIdLen = (authData[53] << 8) | authData[54];
  if (credIdLen < 16 || credIdLen > 256 || authData.length < 55 + credIdLen) return null;
  const credentialId = base64UrlEncode(authData.slice(55, 55 + credIdLen));
  const cose = decodeCbor(authData, 55 + credIdLen);
  if (!cose || !(cose[0] instanceof Map)) return null;
  const key = cose[0];
  if (key.get(1) !== 2 || key.get(3) !== -7 || key.get(-1) !== 1) return null;
  const x = key.get(-2);
  const y = key.get(-3);
  if (!(x instanceof Uint8Array) || !(y instanceof Uint8Array)
    || x.length !== 32 || y.length !== 32) return null;
  return {
    credentialId,
    publicJwk: {
      kty: 'EC', crv: 'P-256',
      x: base64UrlEncode(x), y: base64UrlEncode(y),
    },
    signCount,
  };
}

// Firma assertion ES256: ASN.1 DER -> raw r||s per WebCrypto.
function derToRaw(der: Uint8Array): Uint8Array | null {
  if (der.length < 8 || der[0] !== 0x30) return null;
  let pos = 2;
  if (der[1] & 0x80) pos = 2 + (der[1] & 0x7f);
  const readInt = (): Uint8Array | null => {
    if (der[pos] !== 0x02) return null;
    const len = der[pos + 1];
    const start = pos + 2;
    if (start + len > der.length || len > 33) return null;
    let bytes = der.slice(start, start + len);
    while (bytes.length > 32 && bytes[0] === 0) bytes = bytes.slice(1);
    if (bytes.length > 32) return null;
    const out = new Uint8Array(32);
    out.set(bytes, 32 - bytes.length);
    pos = start + len;
    return out;
  };
  const r = readInt();
  const s = r ? readInt() : null;
  if (!r || !s) return null;
  const raw = new Uint8Array(64);
  raw.set(r, 0);
  raw.set(s, 32);
  return raw;
}

export async function verifyAssertion(
  cred: AdminCredential,
  authDataB64: string,
  clientDataB64: string,
  signatureB64: string,
  expected: ExpectedCeremony,
): Promise<number | null> {
  const clientData = parseClientData(
    clientDataB64, 'webauthn.get', expected.challengeToken, expected.origin,
  );
  if (!clientData) return null;
  const authData = base64UrlDecode(authDataB64);
  const der = base64UrlDecode(signatureB64);
  if (!authData || authData.length < 37 || authData.length > 4096 || !der) return null;
  if (!await rpIdHashOk(authData, expected.rpId)) return null;
  const { flags, signCount } = flagsAndCount(authData);
  if (!userVerified(flags)) return null;
  // Contatore firme: se l'autenticatore lo usa deve crescere (clone detect).
  if ((cred.signCount !== 0 || signCount !== 0) && signCount <= cred.signCount) {
    return null;
  }
  const raw = derToRaw(der);
  if (!raw) return null;
  try {
    const key = await crypto.subtle.importKey(
      'jwk', { ...cred.publicJwk, ext: true },
      { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'],
    );
    const clientHash = new Uint8Array(
      await crypto.subtle.digest('SHA-256', clientData as BufferSource),
    );
    const signed = new Uint8Array(authData.length + clientHash.length);
    signed.set(authData, 0);
    signed.set(clientHash, authData.length);
    const ok = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' }, key, raw as BufferSource, signed as BufferSource,
    );
    return ok ? signCount : null;
  } catch {
    return null;
  }
}
