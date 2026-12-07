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
- body massimo 2 MB;
- rate-limit per IP separati per API e media;
- il marker `x-oplay-client`/`client=` filtra solo l'uso casuale: **non è un
  segreto**, perché il client è pubblico. La protezione reale sono allowlist,
  quota e rate-limit.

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
