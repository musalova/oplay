// Service worker minimo: consente "Aggiungi a schermata Home" e tiene in cache
// la shell dell'app. API e media vanno SEMPRE in rete (il PC è la fonte).
// index.html è NETWORK-FIRST: se restasse cache-first un aggiornamento
// dell'app servirebbe per sempre la vecchia shell con asset hashati spariti.
const CACHE = 'mh-shell-v7';

// ---- Proxy /__pc/* verso il PC pairato ----
// Media (<audio>/<img>) ed EventSource non possono portare header custom: il
// client chiama URL same-origin /__pc/… e QUI si inoltra al PC aggiungendo
// X-MH-Token. Il token non finisce mai in una URL (cronologia, log proxy,
// Referer) — prima era ?token= in chiaro su ogni media. Le credenziali
// arrivano via postMessage dalla pagina e persistono in IndexedDB: il SW può
// essere ucciso e rilanciato senza perdere il pairing.
let pcAuth = null; // {base, token}
const phoneCache = new Map(); // id -> entry (dichiarata qui: la usa il message handler)
let pcAuthP = null;

function swDb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('mh-sw', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
function loadPcAuth() {
  if (pcAuth) return Promise.resolve(pcAuth);
  if (!pcAuthP) {
    // Il valore letto si adotta solo se è ancora la lettura corrente: un
    // savePcAuth intervenuto nel frattempo (auth o clear) è più fresco.
    const p = swDb().then((db) => new Promise((res) => {
      const q = db.transaction('kv', 'readonly').objectStore('kv').get('pc');
      q.onsuccess = () => res(q.result ?? null);
      q.onerror = () => res(null);
    })).then((v) => { if (pcAuthP === p) { pcAuth = v; if (!v) pcAuthP = null; } return pcAuth; }).catch(() => { if (pcAuthP === p) pcAuthP = null; return null; });
    pcAuthP = p;
  }
  return pcAuthP;
}
function savePcAuth(v) {
  pcAuth = v;
  // Invalida la promise-cache: dopo un clear le fetch /__pc/ devono rileggere
  // IndexedDB (→ null → 503), non riusare il token appena cancellato.
  pcAuthP = null;
  // Ritorna la promise del COMMIT: il chiamante la passa a waitUntil, così
  // il browser non uccide il SW a metà scrittura credenziali (pairing perso).
  return swDb().then((db) => new Promise((res) => {
    const tx = db.transaction('kv', 'readwrite');
    if (v) tx.objectStore('kv').put(v, 'pc'); else tx.objectStore('kv').delete('pc');
    tx.oncomplete = () => res();
    tx.onerror = () => res();
    tx.onabort = () => res();
  })).catch(() => {});
}

self.addEventListener('message', (e) => {
  const m = e.data;
  if (m?.t === 'mh-pc-auth' && m.base && m.token) e.waitUntil(savePcAuth({ base: m.base, token: m.token }));
  else if (m?.t === 'mh-pc-clear') e.waitUntil(savePcAuth(null));
  // Blob cancellato/sostituito dalla pagina: la cache in memoria del SW non
  // deve continuare a servire il vecchio file.
  else if (m?.t === 'mh-phone-invalidate') phoneCache.delete(m.id);
});

// /__pc/<path> → <pcBase>/<path> con il token in HEADER. Range inoltrato (seek
// audio), risposta passata così com'è (streaming: SSE e media non si bufferano).
async function proxyPc(req, u) {
  const auth = await loadPcAuth();
  if (!auth) return new Response('PC non configurato', { status: 503 });
  const path = u.pathname.slice('/__pc'.length) + u.search;
  const headers = new Headers();
  for (const h of ['range', 'accept']) {
    const v = req.headers.get(h);
    if (v) headers.set(h, v);
  }
  headers.set('X-MH-Token', auth.token);
  try {
    // signal: propaga l'abort del client (seek/cambio brano di <audio>) alla
    // fetch verso il PC — senza, ogni abort lasciava uno stream zombie che
    // continuava a scaricare il file intero sprecando banda e socket LAN.
    return await fetch(auth.base + path, { method: req.method, headers, signal: req.signal });
  } catch {
    // Client abortito: la risposta è ignorata — conta solo che l'upstream sia morto.
    return new Response('PC irraggiungibile', { status: 502 });
  }
}

// Brani scaricati sul telefono (IndexedDB 'mh-phone'): serviti via HTTP perché
// <audio> demuxa i file frammentati (DASH/fMP4 — l'audio mp4 di YouTube oggi
// arriva così) SOLO via HTTP(S) — da blob: dà MEDIA_ELEMENT_SRC_NOT_SUPPORTED.
const PHONE_DB = 'mh-phone';
// Versione CONDIVISA con phoneLocal.ts (DB_VERSION): se il SW apre per primo
// deve creare lo store, altrimenti avvelena il DB (v1 senza 'tracks' → la
// pagina non riceve più onupgradeneeded e ogni tx fallisce per sempre).
const PHONE_DB_VERSION = 2; // v2 guarisce DB v1 avvelenati senza store
const PHONE_STORE = 'tracks';

function phoneDb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(PHONE_DB, PHONE_DB_VERSION);
    r.onupgradeneeded = () => {
      if (!r.result.objectStoreNames.contains(PHONE_STORE)) {
        r.result.createObjectStore(PHONE_STORE, { keyPath: 'id' });
      }
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function phoneEntry(id) {
  if (phoneCache.has(id)) return phoneCache.get(id);
  const db = await phoneDb();
  const e = await new Promise((res) => {
    const q = db.transaction(PHONE_STORE, 'readonly').objectStore(PHONE_STORE).get(id);
    q.onsuccess = () => res(q.result);
    q.onerror = () => res(undefined);
  });
  if (e) {
    if (phoneCache.size > 3) phoneCache.delete(phoneCache.keys().next().value);
    phoneCache.set(id, e);
  }
  return e;
}
// MIME dai primi 12 byte del blob: i download arrivano spesso come
// application/octet-stream (o type vuoto) e AVFoundation su iOS RIFIUTA di
// riprodurre un octet-stream anche se i byte sono un MP3/MP4 valido.
async function sniffAudioMime(blob) {
  try {
    const b = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
    if (b.length >= 3 && b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) return 'audio/mpeg'; // ID3
    if (b.length >= 2 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return 'audio/mpeg'; // frame sync MP3
    if (b.length >= 8 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return 'audio/mp4'; // ftyp
    if (b.length >= 4 && b[0] === 0x4f && b[1] === 0x67 && b[2] === 0x67 && b[3] === 0x53) return 'audio/ogg'; // OggS
    if (b.length >= 4 && b[0] === 0x66 && b[1] === 0x4c && b[2] === 0x61 && b[3] === 0x43) return 'audio/flac'; // fLaC
    if (b.length >= 4 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46) return 'audio/wav'; // RIFF
    if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'audio/webm'; // EBML
  } catch { /* fallthrough */ }
  return 'audio/mpeg';
}

async function servePhoneAudio(u, req) {
  const id = Number(u.pathname.slice('/__phone/'.length));
  try {
    const en = await phoneEntry(id);
    const blob = en && en.blob;
    if (!blob || !blob.size) return new Response('not found', { status: 404 });
    const type = (!blob.type || blob.type === 'application/octet-stream')
      ? await sniffAudioMime(blob)
      : blob.type;
    // HEAD: stessi header 200/206 ma corpo nullo — Safari lo usa per sondare
    // il tipo prima di aprire lo stream.
    const head = req.method === 'HEAD';
    const range = req.headers.get('range');
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range) || [];
      let start = m[1] ? parseInt(m[1], 10) : 0;
      let end = m[2] ? Math.min(parseInt(m[2], 10), blob.size - 1) : blob.size - 1;
      if (!m[1] && m[2]) { start = Math.max(0, blob.size - parseInt(m[2], 10)); end = blob.size - 1; }
      if (start >= blob.size || start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${blob.size}` } });
      const part = blob.slice(start, end + 1);
      return new Response(head ? null : part, {
        status: 206,
        headers: {
          'Content-Type': type,
          'Content-Length': String(part.size),
          'Content-Range': `bytes ${start}-${end}/${blob.size}`,
          'Accept-Ranges': 'bytes',
        },
      });
    }
    return new Response(head ? null : blob, {
      status: 200,
      headers: { 'Content-Type': type, 'Content-Length': String(blob.size), 'Accept-Ranges': 'bytes' },
    });
  } catch {
    return new Response('err', { status: 500 });
  }
}

self.addEventListener('install', (e) => {
  // addAll tollerante: un asset mancante non deve impedire l'installazione del SW
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['/manifest.webmanifest'])).catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (u.pathname.startsWith('/__pc/')) { e.respondWith(proxyPc(e.request, u)); return; }
  if (u.pathname.startsWith('/__phone/')) { e.respondWith(servePhoneAudio(u, e.request)); return; }
  // API, media e stream esterni: sempre live, mai in cache
  if (u.pathname.startsWith('/api/') || u.pathname === '/proxy' || u.pathname === '/media' || u.pathname.startsWith('/media/') || u.pathname.startsWith('/install/') || u.pathname === '/admin' || u.origin !== location.origin) return;
  // Pagine statiche del relay (hub download, guida, redirect): NON sono la
  // shell della SPA — mai intercettarle e MAI finire in cache come index.html
  // (un giro su /download avvelenava il boot offline dell'app intera).
  if (u.pathname.startsWith('/download') || u.pathname.startsWith('/guida') || u.pathname.startsWith('/dl')) return;
  if (e.request.method !== 'GET') return;
  // Range media (video intro): mai rispondere da cache con un 200 intero,
  // iOS esige 206 — lascia fare alla rete/cache HTTP immutable.
  if (e.request.headers.has('range')) return;

  // Navigazioni: prima la rete (shell sempre fresca), poi la cache se offline.
  // La cache come shell solo per la root vera: la fallback SPA risponde
  // index.html su qualunque path, ma una pagina statica reale (es. /download)
  // non deve MAI essere memorizzata come shell dell'app.
  if (e.request.mode === 'navigate' || u.pathname === '/' || u.pathname.endsWith('.html')) {
    const isShell = u.pathname === '/' || u.pathname === '/index.html';
    e.respondWith(
      fetch(e.request).then((res) => {
        if (res.ok && isShell) { const copy = res.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put('/index.html', copy)).catch(() => {})); }
        return res;
      }).catch(() => caches.match('/index.html')),
    );
    return;
  }

  // Asset hashati e font: cache-first (sono immutabili). MISS+offline → 504
  // onesto: rispondere index.html a un .js produce un errore di modulo opaco
  // ("Unexpected token <") invece di un fallimento diagnostico.
  e.respondWith(
    caches.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
      if (res.ok && (u.pathname.endsWith('.js') || u.pathname.endsWith('.css') || u.pathname.endsWith('.woff2') || u.pathname.endsWith('.mp4'))) {
        const copy = res.clone();
        e.waitUntil(caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {}));
      }
      return res;
    }).catch(() => new Response('offline', { status: 504 }))),
  );
});
