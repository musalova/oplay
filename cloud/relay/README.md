# OPLAY cloud relay

Worker Cloudflare che rende utilizzabile la modalità **senza PC** anche da
browser/iPhone, dove Safari non può chiamare YouTube per via di CORS.

La stessa Worker fa due cose:

1. serve la web app compilata (`out/renderer`) come PWA HTTPS;
2. espone `/proxy` e `/media`, un passthrough CORS limitato agli host YouTube
   necessari a Innertube/googlevideo.

Non è un proxy aperto:

- solo HTTPS e solo host in allowlist (`youtube.com`, `youtubei.googleapis.com`,
  `googlevideo.com`, `ytimg.com`, script BotGuard);
- niente cookie o authorization inoltrati;
- metodi limitati;
- body di richiesta massimo 2 MB, contato sui byte reali in streaming
  (anche chunked/senza `Content-Length`), non solo su quello dichiarato;
- tetti per singola risposta (API 16 MiB, media 256 MiB), budget byte/minuto
  e banda byte/secondo per IP, tutti configurabili via `vars` (tabella sotto);
- rate-limit per IP separati per API e media, **fail-closed di default**: se
  il binding manca o errora il relay risponde 503 invece di restare senza
  quota (`RELAY_FAIL_CLOSED=false` per preferire la disponibilità; i tetti
  byte/banda in-Worker restano attivi comunque);
- contratto host/header validato: gli alias `x-mh-origin`/`x-mh-referer`
  sono accettati solo https verso host YouTube, `x-mh-user-agent` e gli
  header `x-goog-*`/`x-youtube-*` hanno forma e lunghezza limitate, `Range`
  solo singolo intervallo — violazione = 400 senza toccare upstream;
- il marker `x-oplay-client`/`client=` filtra solo l'uso casuale: **non è un
  segreto**, perché il client è pubblico. La protezione reale sono allowlist,
  quota, rate-limit e il token per installazione vero (sotto): invito
  monouso, chiave P-256 sul dispositivo, nessun segreto condiviso.

## Limiti configurabili (Fase 2.5)

Variabili in `wrangler.jsonc` → `vars` (mai segreti), default = valori
espliciti lì. Sono tetti anti-abuso volutamente larghi per non rompere
l'uso iPhone/web senza PC (audio lungo, NAT condivisi, risposte player):

| Variabile | Default | Significato |
|---|---|---|
| `RELAY_MAX_REQUEST_BODY_BYTES` | 2097152 (2 MiB) | body richiesta, byte reali |
| `RELAY_MAX_API_RESPONSE_BYTES` | 16777216 (16 MiB) | singola risposta `/proxy` |
| `RELAY_MAX_MEDIA_RESPONSE_BYTES` | 268435456 (256 MiB) | singola risposta `/media` |
| `RELAY_API_BYTES_PER_MINUTE` | 67108864 (64 MiB) | budget byte/min/IP API (0 = off) |
| `RELAY_MEDIA_BYTES_PER_MINUTE` | 536870912 (512 MiB) | budget byte/min/IP media (0 = off) |
| `RELAY_API_BYTES_PER_SECOND` | 2097152 (2 MiB/s) | banda/IP API, burst 4 s (0 = off) |
| `RELAY_MEDIA_BYTES_PER_SECOND` | 4194304 (4 MiB/s) | banda/IP media, burst 4 s (0 = off) |
| `RELAY_FAIL_CLOSED` | `true` | 503 se rate-limit/config non disponibili |
| `RELAY_REQUIRE_INSTALL_TOKEN` | `false` | enforcement token (dual-mode finché spento) |
| `RELAY_ENROLLMENT_MODE` | `invite` | `invite` monouso / `open` solo test / `closed` |
| `RELAY_TOKEN_SIGNING_KID` | `k1` | kid chiave di firma corrente (non segreto) |
| `RELAY_TOKEN_SIGNING_KID_PREVIOUS` | — | kid chiave precedente, solo overlap rotazione |
| `RELAY_ADMIN_EMERGENCY_UNTIL` | — | epoch secondi; mai attivo in repo, vedi emergenza sotto |

Come agiscono: `Content-Length` dichiarato oltre cap = rifiuto pulito
pre-stream (413 richiesta, 502 risposta, 429 budget con `Retry-After`);
senza lunghezza dichiarata o con lunghezza bugiarda il conteggio in
streaming taglia lo stream appena il cap reale viene superato. La banda
rallenta (token bucket), non taglia: l'audio resta riproducibile.
Budget/banda per IP sono **best-effort in-isolate**: gli isolate Cloudflare
sono multipli ed effimeri, quindi frenano l'abuso da un IP ma non sono una
quota contabile globale; la quota dura resta il rate-limit dei binding.
Configurazione invalida = 503 `relay_misconfigured` in fail-closed
(`/health` dichiara `configOk`/`failClosed`/`requireInstallToken`).

### Token per installazione vero (invito monouso)

Decisione Ivano: niente token statico condiviso, niente account. Flusso:

1. **Invito**: l'operatore crea un codice monouso dalla pagina admin
   standalone `GET /admin` (passkey WebAuthn con verifica utente) oppure
   via API admin con sessione passkey. Il token bootstrap
   `RELAY_ADMIN_TOKEN` serve solo per la prima registrazione della
   passkey: dopo, non è più admin normale (inviti/revoche/audit/
   sostituzione passkey rispondono 401 `bootstrap_disabled`) e funziona
   solo in emergenza esplicita temporanea — operatore imposta
   `RELAY_ADMIN_EMERGENCY_UNTIL` (epoch secondi, scadenza entro 1 ora),
   usa il bootstrap, poi rimuove la variabile; ogni uso è auditato
   (`admin_emergency`). Di persona 15 minuti, link remoto 24 ore. Il link
   porta il codice nel frammento (`/#invite=…`): non arriva al server né ai
   log. Nel registro (D1) finisce solo l'hash del codice.
2. **Riscatto atomico**: il browser/PWA genera una coppia ECDSA P-256
   (privata non esportabile in IndexedDB), firma una challenge monouso e si
   registra (`POST /install/register`): riscatto D1 con UPDATE condizionale,
   un invito = una installazione. Se la scrittura dell'installazione
   fallisce dopo il riscatto, la stessa chiave (id installazione
   deterministico dal thumbprint) può riprendere lo stesso invito entro
   24 ore: l'invito non si brucia per un errore di storage, e nessun'altra
   installazione può riusarlo. Safari e PWA Home sono installazioni
   separate; se lo storage si perde serve un nuovo invito, locale/offline
   non si bloccano mai. Il device token del pairing PC non viene mai usato
   qui: è una credenziale LAN.
3. **Accesso**: access token firmato HMAC (chiave solo lato server,
   `RELAY_TOKEN_SIGNING_KEY` wrangler secret) 24 ore, header
   `x-oplay-install-token` sulle API, mai inoltrato upstream. Controllo
   revoca/generazione con cache in-isolate 60 s (revoca effettiva ~60 s);
   registro giù: cache fino a 5 minuti, poi 503 fail-closed.
4. **Rinnovo**: refresh famiglia max 30 giorni, rotante a ogni rinnovo e
   utilizzabile solo con prova di possesso (firma challenge). Risposta
   persa in rete: il retry col refresh immediatamente precedente entro
   120 secondi (sempre con prova di possesso) è idempotente — riemette lo
   stesso refresh corrente, nessuna revoca. Riuso oltre la grace, o di un
   refresh più vecchio del precedente, = revoca dell'intera famiglia.
   Oltre 30 giorni serve un nuovo invito (stessa chiave, nuova famiglia).
5. **Media**: `<audio>` non manda header. Same-origin cookie HttpOnly
   `Path=/media; SameSite=Strict` rinnovato in silenzio (copre audio lungo
   e range); cross-origin ticket firmato 10 minuti legato a installazione
   e URL esatto (`media_ticket=`). Mai l'access token lungo in query.
6. **Rotazione/revoca**: rotazione chiave firmata da vecchia+nuova
   (`/install/rotate`, generazione++), auto-revoca firmata
   (`/install/revoke`), revoca operatore da pagina admin. Audit minimo
   (tipo/outcome/installazione, niente IP/token/codici), retention 90 giorni.

Registro: **D1** in produzione (`schema.sql`, binding `INSTALL_DB`),
Durable Object `RelayInstallRegistry` come ripiego/test. In
`wrangler.jsonc` nessun binding è attivo e nessun `database_id`
placeholder è committato: il binding D1 si scommenta al deploy con l'id
reale restituito da wrangler (il DO si scommenta solo se scelto come
registro unico — mai entrambi in produzione, il Worker preferisce D1 e
il registro DO resterebbe orfano). Endpoint `/install/*` senza registro
o chiave di firma = 503, mai fail-open; `/health` dichiara
`installAuthReady`/`registryKind`/`signingKid`.

**Rotazione chiave di firma**: ogni token (access/refresh/ticket/
challenge/sessione admin) porta il `kid` della chiave che lo ha firmato.
Procedura: impostare la nuova chiave in `RELAY_TOKEN_SIGNING_KEY` con
nuovo `RELAY_TOKEN_SIGNING_KID`, spostare la vecchia in
`RELAY_TOKEN_SIGNING_KEY_PREVIOUS` (secret) +
`RELAY_TOKEN_SIGNING_KID_PREVIOUS` (var) — in overlap i token vecchi si
verificano con la precedente, i nuovi nascono col nuovo kid. Dopo la
vita massima dei token emessi con la vecchia chiave (refresh 30 giorni;
access 24h, ticket 10 min, admin 15 min, challenge 5 min) rimuovere i
`*_PREVIOUS`: da quel momento i token col vecchio kid sono rifiutati.
Kid sconosciuto o configurazione incoerente = niente firma (503), mai
fallback silenzioso. Rotazione d'emergenza per chiave compromessa:
saltare l'overlap (rimuovere subito la precedente) invalida tutti i
token vivi — le installazioni si ri-registrano con nuovo invito.

**Migrazione dual-mode**: `RELAY_REQUIRE_INSTALL_TOKEN=false` = client
vecchi anonimi rate-limitati continuano a funzionare mentre le
installazioni si registrano; client nuovi contro relay vecchio (senza
`/install/*`) rilevano il 404, lo cachano 24 h e proseguono anonimi.
Enforcement da accendere al 95% di installazioni attive registrate o dopo
2 release/30 giorni; rollback del codice non invalida i token già emessi
(chiave di firma invariata) e con enforcement spento torna il dual-mode.

**Prima del deploy** (passi reali, non simulati in repo): creare D1
(`wrangler d1 create oplay-relay-installs`), applicare `schema.sql`,
scommentare il binding `d1_databases` in `wrangler.jsonc` inserendo il
`database_id` restituito, impostare i segreti con `wrangler secret put`
(chiave di firma + bootstrap), registrare la passkey operatore da
`/admin` sul dominio reale, verificare costi/limiti Cloudflare correnti.
Finché questi passi non sono fatti, un deploy lascia `/install/*` a 503
e il proxy in dual-mode: nessun registro finto viene creato.

## Deploy

Prerequisiti: un account Cloudflare con Workers attivato e un subdomain
`workers.dev`. Il primo login/apertura può richiedere l'accettazione dei
termini Cloudflare Workers.

```sh
npx --yes wrangler@4.170.0 login
npm run deploy:relay
```

`npm run deploy:relay` ricostruisce il renderer, copia gli asset in
`cloud/relay/public` (cartella generata, ignorata da git) e pubblica la Worker.

Alla fine Wrangler stampa un URL tipo:

```text
https://oplay-relay.<subdomain>.workers.dev
```

Quello è anche l'URL pubblico da far aprire a chi non ha un PC. Su quel
dominio il renderer scopre automaticamente il relay same-origin. Per rendere
il relay disponibile anche ai browser/iPhone pairati a un PC in LAN, copia lo
stesso URL in `src/shared/cloud-relay.json` (`url`) e fai una nuova
release/deploy.

## Primo deploy su un account nuovo

Se l'account non ha mai usato Workers, il deploy chiede la registrazione del
subdomain `workers.dev` (scelta permanente, una per account). Dopo la
registrazione il DNS risponde subito ma l'edge TLS può impiegare alcuni minuti
a provisioning: nel frattempo curl/fetch falliscono con handshake error. Non è
un problema del Worker — riprova dopo 2-10 minuti.

## Verifica

```sh
curl https://oplay-relay.<subdomain>.workers.dev/health
node scripts/test-cloud-relay.mjs https://oplay-relay.<subdomain>.workers.dev
node scripts/audit-cloud-relay-browser.mjs https://oplay-relay.<subdomain>.workers.dev
```

Il secondo test è live e fuori CI: risolve un video attraverso il relay e
prova primo/ultimo byte dello stream. Serve a intercettare il rischio principale
di architettura: gli URL googlevideo sono firmati per l'IP che ha fatto la
player request. Se le richieste API e media uscissero da Cloudflare con IP
diversi, il byte finale darebbe 403.

Il terzo apre la PWA in Chrome reale e verifica il percorso utente completo:
«Continua senza PC», service worker, ricerca, riproduzione oltre i primi
secondi, seek/range e PoToken BotGuard.

## Limiti e rischi operativi

Piano Workers Free, al momento della scrittura:

- 100.000 richieste/giorno complessive;
- 10 ms CPU per invocazione;
- risposte anche grandi/streaming, senza un limite di dimensione pubblicato.

Le richieste agli asset statici della web app non consumano come le invocazioni
Worker, ma ogni ricerca/player/probe/range media sì. Il rate-limit riduce gli
abusi, non li elimina. Se il progetto cresce serve monitorare il grafico
Workers nell'account Cloudflare e valutare piano pagamento, relay personale o
un backend con IP di uscita stabile.

Attenzione anche ai termini Cloudflare: l'uso della rete per quantità
sproporzionate di audio/video/large-file provenienti da origini esterne può
essere limitato sui piani self-service. Il relay non copia né conserva musica
— i byte passano in streaming e risponde `cache-control: no-store` — ma il
traffico audio resta significativo. Per un uso pubblico duraturo va tenuto
sotto controllo questo rischio contrattuale, non solo quello tecnico.

Infine YouTube può sempre bloccare o limitare richieste da IP datacenter. Il
resolver mantiene la cascata client, la validazione anti-gating e il fallback
Audius già esistenti; il relay cambia il trasporto, non promette disponibilità
assoluta del catalogo.
