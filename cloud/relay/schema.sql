-- Schema D1 del registro installazioni relay (Fase 2.5, token per
-- installazione vero). Applicare SOLO al deploy, dopo aver creato il
-- database reale (nessun database_id è inventato nel repo):
--   wrangler d1 create oplay-relay-installs
--   wrangler d1 execute oplay-relay-installs --remote --file=schema.sql
-- poi scommentare il binding d1_databases in wrangler.jsonc inserendo il
-- database_id restituito (nessun placeholder è committato nel repo).
-- Rollback: il Worker senza binding INSTALL_DB/INSTALL_REGISTRY risponde
-- 503 su /install/* e, con enforcement spento, il proxy resta in dual-mode;
-- i token già emessi non vengono invalidati da un rollback del codice.

CREATE TABLE IF NOT EXISTS installs (
  id TEXT PRIMARY KEY,
  thumbprint TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  generation INTEGER NOT NULL,
  record_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS installs_thumbprint
  ON installs (thumbprint) WHERE thumbprint <> '';
CREATE INDEX IF NOT EXISTS installs_status ON installs (status);

-- Inviti monouso: solo hash del codice. Riscatto atomico via UPDATE
-- condizionale; ripresa consentita alla stessa installazione entro 24h
-- se la scrittura dell'installazione è fallita dopo il riscatto.
CREATE TABLE IF NOT EXISTS invites (
  code_hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  consumed_by TEXT
);

-- Anti-replay challenge: INSERT OR IGNORE su jti.
CREATE TABLE IF NOT EXISTS nonces (
  jti TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS nonces_expires ON nonces (expires_at);

-- Audit minimo (niente IP, token, codici, chiavi), retention 90 giorni
-- applicata dal Worker a ogni scrittura.
CREATE TABLE IF NOT EXISTS audit (
  at INTEGER NOT NULL,
  type TEXT NOT NULL,
  install_id TEXT,
  outcome TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_at ON audit (at);

-- Passkey operatore per la pagina admin standalone: una riga, solo chiave
-- pubblica. Registrazione reale al deploy con la passkey di Ivano.
CREATE TABLE IF NOT EXISTS admin_credential (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  record_json TEXT NOT NULL
);
