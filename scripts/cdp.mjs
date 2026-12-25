// Libreria CDP condivisa per audit e test runtime (Fase 2.3).
//
// Prima ogni audit copiava lo stesso boilerplate (WebSocket, sleep, send/ev,
// porte fisse 92xx, spawn di electron.exe): 30 copie divergenti, con semantiche
// diverse nascoste nelle copie (ev che lancia vs ev che ritorna 'ERR: ...',
// send che risolve il risultato vs il messaggio intero). Qui la semantica è
// una sola e dichiarata; gli audit che dipendevano dalla variante "soft"
// usano evSoft/evOrUndefined, che la replicano esplicitamente.
//
// Semantica:
//   send(method, params, opts)  → risolve `result`, rigetta su errore CDP o
//                                 timeout (default 300s: le generazioni
//                                 stazione reali possono durare minuti).
//   ev(expr, opts)              → valore dell'espressione; LANCIA Error con la
//                                 descrizione dell'eccezione renderer.
//   evSoft(expr, opts)          → come i vecchi ev copiati: 'ERR: ...' su
//                                 eccezione, fallback configurabile se il
//                                 valore è undefined ('json'|'null'|'undefined').
//   evOrUndefined(expr, opts)   → valore o undefined su qualsiasi errore.
//   waitFor(expr, opts)         → true/false (mai eccezione per timeout):
//                                 gli errori di valutazione durante il polling
//                                 (navigazione in corso) sono ritentati.
// Porte: sempre dinamiche (freePort) per i processi lanciati dagli script;
// connectCdp su porta esplicita solo per target esterni (adb forward, Chrome
// già aperto, app in esecuzione). Niente dipendenze: WebSocket globale Node 22+.
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Porta TCP libera su 127.0.0.1 (bind effimero, poi rilasciata). */
export function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

/**
 * Contatore PASS/FAIL riusabile: check(name, ok, extra) stampa e conta.
 * Gli audit con formati particolari (WARN, ok-first) tengono il loro wrapper.
 */
export function createChecker() {
  let passed = 0;
  let failed = 0;
  return {
    check(name, ok, extra = '') {
      console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`);
      if (ok) passed++; else failed++;
      return !!ok;
    },
    pass(name, extra = '') { return this.check(name, true, extra); },
    fail(name, extra = '') { return this.check(name, false, extra); },
    get passed() { return passed; },
    get failed() { return failed; },
    get failures() { return failed; },
    get ok() { return failed === 0; },
    summary(label = 'controlli') {
      console.log(`\n${passed} pass, ${failed} fail (${label})`);
      return failed === 0;
    },
  };
}

export const selectorExpression = (selector) =>
  `!!document.querySelector(${JSON.stringify(selector)})`;
export const textExpression = (text) =>
  `!!document.body && document.body.innerText.includes(${JSON.stringify(text)})`;

/**
 * Polling su una funzione ev qualsiasi (testabile offline con ev finto).
 * Ritorna true appena l'espressione è truthy, false a timeout. Gli errori
 * di ev (target in navigazione, contesto distrutto) non abortiscono.
 */
export async function waitForEv(ev, expression, { timeoutMs = 12_000, intervalMs = 120 } = {}) {
  const start = Date.now();
  for (;;) {
    try { if (await ev(expression)) return true; } catch { /* navigazione in corso: riprova */ }
    if (Date.now() - start >= timeoutMs) return false;
    await sleep(intervalMs);
  }
}

const exceptionText = (details) =>
  details?.exception?.description || details?.text || 'eccezione renderer sconosciuta';

/**
 * Client CDP sopra un WebSocket già aperto (esportato per i test unitari
 * con ws finto). logs/errors/exceptions sono raccolti da Log.entryAdded,
 * Runtime.consoleAPICalled ed exceptionThrown (serve Runtime/Log enable:
 * connectCdp li attiva di default).
 */
export function createCdpClient(ws, page = null, { defaultTimeoutMs = 300_000 } = {}) {
  let seq = 0;
  const pending = new Map();
  const logs = [];
  const errors = [];
  const warnings = [];
  const exceptions = [];

  ws.addEventListener('message', ({ data }) => {
    let msg;
    try { msg = JSON.parse(String(data)); } catch { return; }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject, timer, method } = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(timer);
      if (msg.error) reject(new Error(`CDP ${method}: ${msg.error.message ?? JSON.stringify(msg.error)}`));
      else resolve(msg.result);
      return;
    }
    if (msg.method === 'Log.entryAdded') {
      const entry = msg.params?.entry ?? {};
      const line = `${entry.level}: ${entry.text}`;
      logs.push(line);
      if (entry.level === 'error') errors.push(line);
      if (entry.level === 'warning') warnings.push(line);
    } else if (msg.method === 'Runtime.consoleAPICalled') {
      const text = (msg.params?.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ');
      const line = `${msg.params?.type}: ${text}`;
      logs.push(line);
      if (msg.params?.type === 'error') errors.push(line);
      if (msg.params?.type === 'warning') warnings.push(line);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const text = exceptionText(msg.params?.exceptionDetails);
      exceptions.push(text);
      errors.push(`EXCEPTION: ${text}`);
      logs.push(`exception: ${text}`);
    }
  });
  ws.addEventListener('close', () => {
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(new Error('CDP: WebSocket chiuso'));
    }
    pending.clear();
  });

  const send = (method, params = {}, { timeoutMs = defaultTimeoutMs } = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP timeout: ${method} (${timeoutMs}ms)`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer, method });
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (e) {
        pending.delete(id);
        clearTimeout(timer);
        reject(e);
      }
    });

  const evRaw = (expression, { timeoutMs, evaluateTimeoutMs } = {}) =>
    send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      ...(evaluateTimeoutMs ? { timeout: evaluateTimeoutMs } : {}),
    }, { timeoutMs: timeoutMs ?? (evaluateTimeoutMs ? evaluateTimeoutMs + 5_000 : defaultTimeoutMs) });

  const ev = async (expression, opts) => {
    const r = await evRaw(expression, opts);
    if (r?.exceptionDetails) throw new Error(exceptionText(r.exceptionDetails));
    return r?.result?.value;
  };

  // Replica esatta dei vecchi ev "soft" copiati negli audit.
  const evSoft = async (expression, { slice = 400, errSlice, fallback = 'json', ...opts } = {}) => {
    let r;
    try {
      r = await evRaw(expression, opts);
    } catch (e) {
      return `ERR: ${e?.message ?? e}`;
    }
    const v = r?.result;
    if (v && v.value !== undefined) return v.value;
    if (r?.exceptionDetails) {
      const text = exceptionText(r.exceptionDetails);
      return `ERR: ${errSlice ? text.slice(0, errSlice) : text}`;
    }
    if (fallback === 'null') return null;
    if (fallback === 'undefined') return undefined;
    return JSON.stringify(r).slice(0, slice);
  };

  const evOrUndefined = async (expression, opts) => {
    try { return await ev(expression, opts); } catch { return undefined; }
  };

  const waitFor = (expression, opts = {}) =>
    waitForEv(ev, opts.selector ? selectorExpression(expression) : expression, opts);
  const waitForSelector = (selector, opts) => waitForEv(ev, selectorExpression(selector), opts);
  const waitForText = (text, opts) => waitForEv(ev, textExpression(text), opts);

  const screenshot = async (path, opts = {}) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png', ...opts });
    const buf = Buffer.from(data, 'base64');
    if (!path) return buf;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, buf);
    return path;
  };

  const enableLogs = async () => {
    await Promise.allSettled([send('Log.enable'), send('Runtime.enable')]);
  };

  return {
    ws,
    page,
    logs,
    errors,
    warnings,
    exceptions,
    send,
    ev,
    evRaw,
    evSoft,
    evOrUndefined,
    waitFor,
    waitForSelector,
    waitForText,
    screenshot,
    enableLogs,
    close: () => { try { ws.close(); } catch { /* già chiuso */ } },
  };
}

/**
 * Si attacca a un target CDP esistente: { port } (poll di /json finché la
 * pagina c'è), { url: 'ws://…' } diretto, o { url: 'http://host:port' }.
 * pageMatch: funzione(page)->bool o stringa contenuta nell'URL; default
 * prima pagina type=page. Attiva Runtime/Page/Log (best-effort: su WebView
 * Android alcuni domini possono mancare).
 */
export async function connectCdp({
  port,
  url,
  host = '127.0.0.1',
  timeoutMs = 30_000,
  pageMatch,
  enable = true,
  defaultTimeoutMs,
} = {}) {
  const deadline = Date.now() + timeoutMs;
  let wsUrl;
  let page = null;
  if (url && /^wss?:\/\//.test(url)) {
    wsUrl = url;
  } else {
    const base = url ? url.replace(/\/+$/, '') : `http://${host}:${port}`;
    const match = typeof pageMatch === 'function'
      ? pageMatch
      : (p) => p.type === 'page' && (!pageMatch || p.url.includes(pageMatch));
    while (!page && Date.now() < deadline) {
      try {
        const pages = await (await fetch(`${base}/json`)).json();
        page = pages.find((p) => p.webSocketDebuggerUrl && match(p)) ?? null;
      } catch { /* target non ancora su */ }
      if (!page) await sleep(250);
    }
    if (!page) throw new Error(`CDP non raggiungibile su ${base} entro ${timeoutMs}ms`);
    wsUrl = page.webSocketDebuggerUrl;
  }
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`CDP: apertura WebSocket oltre ${timeoutMs}ms`)),
      Math.max(1, deadline - Date.now()),
    );
    ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    ws.addEventListener('error', (e) => {
      clearTimeout(timer);
      reject(new Error(`CDP: WebSocket error (${e?.message ?? 'connessione rifiutata'})`));
    }, { once: true });
  });
  const client = createCdpClient(ws, page, { defaultTimeoutMs });
  if (enable) {
    await Promise.allSettled([
      client.send('Runtime.enable'),
      client.send('Page.enable'),
      client.send('Log.enable'),
    ]);
  }
  return client;
}

function collectOutput(proc) {
  let out = '';
  proc.stdout?.on('data', (d) => { out += String(d); });
  proc.stderr?.on('data', (d) => { out += String(d); });
  return () => out;
}

function launchResult(proc, port, cdp, getOutput) {
  const kill = () => {
    cdp?.close();
    try { proc.kill(); } catch { /* già morto */ }
  };
  const close = async () => {
    cdp?.close();
    if (proc.exitCode !== null || proc.signalCode) return;
    const exited = new Promise((r) => proc.once('exit', r));
    try { proc.kill('SIGTERM'); } catch { return; }
    await Promise.race([exited, sleep(3_000)]);
    if (proc.exitCode === null && !proc.signalCode) {
      try { proc.kill('SIGKILL'); } catch { /* già morto */ }
      await Promise.race([exited, sleep(1_000)]);
    }
  };
  return {
    proc,
    port,
    cdp,
    kill,
    close,
    get mainLog() { return getOutput(); },
    output: getOutput,
  };
}

// Persisti mh-debug in localStorage: sopravvive a reload/navigazioni che
// perdono la query (es. link boot-retry ./index.html nell'audit loading).
// Best effort: origin opaco/about:blank non ha localStorage utilizzabile.
async function persistDebugFlag(cdp) {
  try { await cdp.ev(`localStorage.setItem('mh-debug', '1'); 'ok'`); } catch { /* niente da persistere */ }
}

/**
 * Lancia l'app Electron buildata (out/main/index.js o entry custom, es. i
 * wrapper con ipcMain stubbato) su porta CDP dinamica e si connette.
 * ELECTRON_RUN_AS_NODE viene sempre rimosso. userDataDir omesso = profilo
 * reale (solo dove l'audit lo faceva già di proposito). debugPort:false
 * lancia senza CDP (audit che osservano solo il filesystem).
 */
export async function launchElectron({
  root,
  entry,
  electronBin,
  userDataDir,
  env,
  extraArgs = [],
  stdio = 'ignore',
  timeoutMs = 45_000,
  pageMatch,
  connect = true,
  debugPort = true,
  defaultTimeoutMs,
} = {}) {
  const bin = electronBin ?? join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
  const main = entry ?? join(root, 'out', 'main', 'index.js');
  const port = debugPort ? await freePort() : null;
  const fullEnv = { ...process.env, ...env };
  delete fullEnv.ELECTRON_RUN_AS_NODE;
  const args = [
    main,
    ...(debugPort ? [`--remote-debugging-port=${port}`] : []),
    ...(userDataDir ? [`--user-data-dir=${userDataDir}`] : []),
    // La finestra dell'audit non riceve mai il focus del sistema operativo:
    // senza queste flag Chromium la strozza — rAF a ~2fps, animazioni
    // framer-motion quantizzate sui tick radi (una transizione da 0.4s
    // misurata in 1.5-2s), timer rallentati. Ogni misura temporale degli
    // audit diventerebbe artefatto del harness invece che verità.
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
    ...extraArgs,
  ];
  const proc = spawn(bin, args, { env: fullEnv, stdio, cwd: root });
  const getOutput = collectOutput(proc);
  let cdp = null;
  if (connect && debugPort) {
    try {
      cdp = await connectCdp({ port, timeoutMs, pageMatch, defaultTimeoutMs });
      await persistDebugFlag(cdp);
      // Anche con le flag la pagina resta inattiva: portarla in primo piano
      // completa il quadro (hasFocus, compositing a piena velocità).
      await cdp.send('Page.bringToFront').catch(() => {});
    } catch (e) {
      try { proc.kill('SIGKILL'); } catch { /* già morto */ }
      throw e;
    }
  }
  return launchResult(proc, port, cdp, getOutput);
}

/**
 * Aggiunge ?mh-debug=1 a un URL http(s): i debug globals del renderer
 * (__app, __mhRemote, …) esistono solo con quel flag o con localStorage
 * 'mh-debug'='1' (Fase 2.2). Electron lo aggiunge da solo col
 * --remote-debugging-port; per Chrome lo gestisce questa libreria.
 */
export function withDebugFlag(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return url;
    u.searchParams.set('mh-debug', '1');
    return u.toString();
  } catch { return url; }
}

/**
 * Lancia Chrome (headless o no, a seconda di extraArgs) su porta CDP
 * dinamica e si connette alla pagina che matcha pageMatch/url.
 * Binario: opzione chromeBin, env OPLAY_CHROME, o il path Windows standard.
 * L'URL riceve ?mh-debug=1 e il flag viene anche persistito in
 * localStorage, così sopravvive alle Page.navigate successive dello
 * stesso origin (standalone/parity navigano di nuovo a BASE nudo).
 */
export async function launchChrome({
  chromeBin,
  userDataDir,
  url,
  extraArgs = [],
  env,
  stdio = 'ignore',
  timeoutMs = 30_000,
  pageMatch,
  connect = true,
  defaultTimeoutMs,
} = {}) {
  const bin = chromeBin ?? process.env.OPLAY_CHROME
    ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const port = await freePort();
  const args = [
    `--remote-debugging-port=${port}`,
    ...(userDataDir ? [`--user-data-dir=${userDataDir}`] : []),
    ...extraArgs,
    ...(url ? [withDebugFlag(url)] : []),
  ];
  const proc = spawn(bin, args, { env: { ...process.env, ...env }, stdio });
  const getOutput = collectOutput(proc);
  let cdp = null;
  if (connect) {
    try {
      cdp = await connectCdp({ port, timeoutMs, pageMatch, defaultTimeoutMs });
      await persistDebugFlag(cdp);
    } catch (e) {
      try { proc.kill('SIGKILL'); } catch { /* già morto */ }
      throw e;
    }
  }
  return launchResult(proc, port, cdp, getOutput);
}
