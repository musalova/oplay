// Logica di verifica firma self-signed per gli aggiornamenti desktop.
// Il bug originario: il verifier stock electron-updater richiede Status=Valid,
// impossibile per un self-signed non nel Trusted Root → update sempre scartati.
import { describe, it, expect } from 'vitest';
import { evaluateSignature, PINNED_SIGNER_THUMBPRINTS } from '../src/main/services/selfSignedVerify';

const THUMB = PINNED_SIGNER_THUMBPRINTS[0];
const validSelfSigned = {
  Status: 1, // UnknownError: catena non fidata, firma crittograficamente valida
  StatusMessage: 'catena termina in una CA non presente nell\'elenco locale',
  SignerCertificate: { Subject: 'CN=OPLAY', Thumbprint: THUMB },
};
const pubs = ['OPLAY'];

describe('evaluateSignature — accettazione', () => {
  it('accetta self-signed integro (UnknownError) con CN e thumbprint corretti', () => {
    expect(evaluateSignature(validSelfSigned, pubs)).toBeNull();
  });
  it('accetta Status Valid (cert in root, es. macchina di build)', () => {
    expect(evaluateSignature({ ...validSelfSigned, Status: 0 }, pubs)).toBeNull();
  });
  it('accetta NotTrusted: resta un fallimento di catena, non di integrità', () => {
    expect(evaluateSignature({ ...validSelfSigned, Status: 4 }, pubs)).toBeNull();
  });
  it('accetta publisherName come DN completo quando tutte le chiavi combaciano', () => {
    expect(evaluateSignature(validSelfSigned, ['CN=OPLAY'])).toBeNull();
  });
  it('thumbprint case/spazi normalizzati', () => {
    const lower = { ...validSelfSigned, SignerCertificate: { Subject: 'CN=OPLAY', Thumbprint: THUMB.toLowerCase() } };
    expect(evaluateSignature(lower, pubs)).toBeNull();
  });
  it('senza pin configurato basta il CN (comportamento declassato documentato)', () => {
    expect(evaluateSignature(validSelfSigned, pubs, [])).toBeNull();
  });
});

describe('evaluateSignature — rifiuto', () => {
  it('RIFIUTA HashMismatch: file manomesso dopo la firma', () => {
    const r = evaluateSignature({ ...validSelfSigned, Status: 3 }, pubs);
    expect(r).toMatch(/manomissione/);
  });
  it('RIFIUTA NotSigned', () => {
    expect(evaluateSignature({ ...validSelfSigned, Status: 2 }, pubs)).not.toBeNull();
  });
  it('RIFIUTA status sconosciuti futuri (conservativo)', () => {
    expect(evaluateSignature({ ...validSelfSigned, Status: 5 }, pubs)).not.toBeNull();
    expect(evaluateSignature({ ...validSelfSigned, Status: 6 }, pubs)).not.toBeNull();
    expect(evaluateSignature({ ...validSelfSigned, Status: 99 }, pubs)).not.toBeNull();
  });
  it('RIFIUTA cert mancante anche con status ok', () => {
    expect(evaluateSignature({ Status: 1, SignerCertificate: null }, pubs)).toMatch(/senza firma/);
    expect(evaluateSignature({ Status: 1 }, pubs)).toMatch(/senza firma/);
  });
  it('RIFIUTA CN diverso — il teatro del self-signed non conta: altro cert CN=evil', () => {
    const evil = { ...validSelfSigned, SignerCertificate: { Subject: 'CN=EvilCorp', Thumbprint: THUMB } };
    expect(evaluateSignature(evil, pubs)).toMatch(/firmatario inatteso/);
  });
  it('RIFIUTA thumbprint diverso anche con CN uguale — chiave privata diversa', () => {
    const other = { ...validSelfSigned, SignerCertificate: { Subject: 'CN=OPLAY', Thumbprint: 'AAAA64084779F9E7F80E4B943A211133EEBE53B6' } };
    expect(evaluateSignature(other, pubs)).toMatch(/thumbprint/);
  });
  it('RIFIUTA dati illeggibili/nulli', () => {
    expect(evaluateSignature(null, pubs)).not.toBeNull();
    expect(evaluateSignature({}, pubs)).not.toBeNull();
  });
  it('RIFIUTA DN parzialmente diverso (CN giusto ma O sbagliata)', () => {
    const mixed = { ...validSelfSigned, SignerCertificate: { Subject: 'CN=OPLAY, O=Evil', Thumbprint: THUMB } };
    expect(evaluateSignature(mixed, ['CN=OPLAY, O=OPLAY'])).toMatch(/firmatario inatteso/);
  });
});
