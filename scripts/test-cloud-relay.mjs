// Prova live del relay cloud — NON gira in CI. Verifica il rischio tecnico
// critico: gli URL googlevideo sono firmati per l'IP che risolve la player
// request; il test controlla se il fetch /media dallo stesso Worker riesce.
// Uso: node scripts/test-cloud-relay.mjs https://oplay-relay.<sub>.workers.dev [videoId] [client]
import vm from 'node:vm';
import { Innertube, Platform } from 'youtubei.js';

const relay = (process.argv[2] || process.env.MH_CLOUD_RELAY || '').replace(/\/+$/, '');
const videoId = process.argv[3] || 'dQw4w9WgXcQ';
const clientName = process.argv[4] || 'IOS';
if (!/^https:\/\//.test(relay) && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(relay)) {
  console.error('Uso: node scripts/test-cloud-relay.mjs https://oplay-relay.<sub>.workers.dev [videoId] [client]');
  process.exit(2);
}

// Il decoder n/signature dei client TV vuole un evaluator JS. Qui siamo in
// Node (non nel browser): vm isolato minimo, stesso contratto di Platform.shim.
Platform.shim.eval = async (data) => vm.runInNewContext(
  `(function(){
${String(data?.output ?? '')}
})()`,
  Object.create(null),
  { timeout: 1500 },
);

const exact = new Set([
  'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com',
  'suggestqueries-clients6.youtube.com', 'youtubei.googleapis.com',
  'jnn-pa.googleapis.com', 'www.gstatic.com', 'ssl.gstatic.com',
]);
const allowed = (host) => exact.has(host) || host.endsWith('.googlevideo.com') || host.endsWith('.ytimg.com');
const pass = new Set(['accept', 'accept-language', 'content-type', 'range', 'if-range', 'if-none-match', 'if-modified-since', 'x-user-agent', 'dnt']);

async function relayFetch(input, init) {
  const isReq = typeof Request !== 'undefined' && input instanceof Request;
  const target = isReq ? input.url : String(input);
  let host = '';
  try { host = new URL(target).hostname; } catch { return fetch(input, init); }
  if (!allowed(host)) return fetch(input, init);
  const method = (init?.method ?? (isReq ? input.method : 'GET')).toUpperCase();
  const media = host.endsWith('.googlevideo.com') && (method === 'GET' || method === 'HEAD');
  const headers = new Headers();
  headers.set('x-oplay-client', 'oplay-relay-client/1');
  const merged = new Headers(isReq ? input.headers : undefined);
  for (const [k, v] of new Headers(init?.headers ?? []).entries()) merged.set(k, v);
  for (const [raw, v] of merged.entries()) {
    const k = raw.toLowerCase();
    if (k === 'origin') headers.set('x-mh-origin', v);
    else if (k === 'referer') headers.set('x-mh-referer', v);
    else if (k === 'user-agent') headers.set('x-mh-user-agent', v);
    else if (pass.has(k) || k.startsWith('x-goog-') || k.startsWith('x-youtube-')) headers.set(k, v);
  }
  let body = init?.body;
  if (body == null && isReq && method !== 'GET' && method !== 'HEAD') body = await input.clone().arrayBuffer().catch(() => undefined);
  const url = `${relay}${media ? '/media' : '/proxy'}?url=${encodeURIComponent(target)}`;
  return fetch(url, { method, headers, body: method === 'GET' || method === 'HEAD' ? undefined : body });
}

async function probe(url, range) {
  const r = await relayFetch(url, { headers: { Range: range } });
  return { status: r.status, contentRange: r.headers.get('content-range'), type: r.headers.get('content-type') };
}

console.log(`[relay-live] health ${relay}/health`);
const health = await fetch(`${relay}/health`);
if (!health.ok) throw new Error(`health HTTP ${health.status}`);
console.log('[relay-live] health ok');

console.log(`[relay-live] risolvo ${videoId} con client ${clientName} attraverso il relay…`);
const yt = await Innertube.create({ fetch: relayFetch, generate_session_locally: false, retrieve_player: true });
const info = await yt.getBasicInfo(videoId, { client: clientName });
const formats = [...(info.streaming_data?.adaptive_formats ?? []), ...(info.streaming_data?.formats ?? [])];
const fmt = formats.find((f) => f.has_audio && !f.has_video) ?? formats[0];
if (!fmt) throw new Error('nessun formato restituito');
const streamUrl = typeof fmt.url === 'string' ? fmt.url : await fmt.decipher?.(yt.session.player);
if (!streamUrl) throw new Error('URL stream non risolto');
const u = new URL(streamUrl);
console.log(`[relay-live] googlevideo host=${u.hostname} ip=${u.searchParams.get('ip') || '(assente)'} clen=${u.searchParams.get('clen') || '?'}`);

const first = await probe(streamUrl, 'bytes=0-0');
console.log('[relay-live] probe primo byte:', first);
let clen = Number(u.searchParams.get('clen'));
if (!(clen > 2) && first.contentRange) {
  const m = /\/(\d+)\s*$/.exec(first.contentRange);
  clen = m ? Number(m[1]) : 0;
}
const last = clen > 2 ? await probe(streamUrl, `bytes=${clen - 1}-${clen - 1}`) : { status: 0, error: 'clen ignoto' };
console.log('[relay-live] probe ultimo byte:', last);
if (first.status !== 206 && first.status !== 200) throw new Error('primo byte non servito');
if (last.status !== 206 && last.status !== 200) throw new Error('ultimo byte non servito: possibile IP-binding/gating');
console.log('[relay-live] OK: il media passa dal relay senza mismatch IP evidente');
