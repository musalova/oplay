# OPLAY — note per agenti

Indice snello (Fase 2.4, dicembre 2026). Gli invarianti vivono nei file per
area sotto `docs/agents/`: **una sola fonte per ogni invariante** — se cambi
un comportamento descritto lì, aggiorna quel file nello stesso commit, non
questo indice. Prima di modificare codice, leggi il file dell'area toccata.

## Mappa

| Area | File | Contiene |
|---|---|---|
| Git, CI, comandi, ambiente | [docs/agents/01-git-ci-comandi.md](docs/agents/01-git-ci-comandi.md) | identità commit, cosa NON va in git, gate CI, comandi dev/audit/release, procedura tag, vincoli ambiente |
| Architettura e rebrand | [docs/agents/02-architettura.md](docs/agents/02-architettura.md) | interni `masterhype` da non rinominare, migrazioni userData/cartella musica, struttura main/renderer/shared/Android, duplicazioni chiuse (sanitize/formatter/M3U/QueueRow/debug globals) |
| Multi-utente e remoto | [docs/agents/03-multiutente-remoto.md](docs/agents/03-multiutente-remoto.md) | profili, allowlist canali remoti con livelli (default-deny), redazione segreti, standalone senza PC, auto-update APK, pairing in tre percorsi |
| Stazioni e gusti | [docs/agents/04-stazioni-gusti.md](docs/agents/04-stazioni-gusti.md) | statistiche d'ascolto, contratto stadi pipeline, Anno in musica, motore stazioni (mai autoplay al click), feature Spotify-like |
| Player, stream, download | [docs/agents/05-player-stream-download.md](docs/agents/05-player-stream-download.md) | gating anti-bot YouTube, catena PoToken, ffmpeg on-demand, trappole player/ricerca, audio iPhone/iPad, copertine |
| UI e installer | [docs/agents/06-ui-installer.md](docs/agents/06-ui-installer.md) | trappola grid responsive, sistema visivo e verifica grafica, trappole installer NSIS |
| Hardening | [docs/agents/07-hardening.md](docs/agents/07-hardening.md) | passaggi ottobre–dicembre 2026: vincoli tuttora validi (segreti `safeStorage`, segnali telefono-first, telefono device principale) |

## Regole trasversali

- **Gate separati**: implementare, committare, pushare e rilasciare sono
  decisioni distinte di Ivano, una alla volta. Nel dubbio si lascia il
  working tree modificato e si riporta.
- **Superficie remota**: mai allargarla senza classificare il canale
  nell'allowlist (`remoteGuards.ts`); un canale nuovo non classificato è
  desktop-only di default e il test matrice deve rompersi apposta.
- **Segreti**: mai in chat, log o report; redatti verso ogni chiamante
  remoto, cifrati a riposo con `safeStorage` (dettagli in 03 e 07).
- **Verifiche prima di dire "fatto"**: typecheck, lint 0 warning, test
  completi, build, audit produzione; Android con JDK 21 se tocchi codice
  condiviso. Riporta i conteggi esatti e i residui.
- **Documentazione**: `README.md` è la faccia pubblica (prerequisiti,
  troubleshooting); `docs/ANALISI.md` è la fotografia architetturale
  aggiornata; questi file `docs/agents/` sono gli invarianti operativi.
