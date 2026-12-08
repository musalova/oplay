// Traduzione testi (translateLyrics): batch newline-joined, fallback per-riga,
// cache content-addressed, guardia anti-avvelenamento. Tutto offline: la fetch
// è iniettata (__setTranslateFetchForTests) e imita il formato gtx di Google.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';

const store = new Map<string, string>();
const g = globalThis as Record<string, unknown>;
g.localStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => { store.set(k, String(v)); },
  removeItem: (k: string) => { store.delete(k); },
  clear: () => store.clear(),
};

interface Call { url: string; q: string }
const CALLS: Call[] = [];
// translateFn: funzione applicata riga per riga dal fake traduttore
let translateFn: (s: string) => string = (s) => `IT:${s}`;
let detectLang = 'en';
// mergeLines simula la segmentazione anomala: tutta la risposta in un segmento solo
let mergeLines = false;
let failAll = false;

// Imita la risposta gtx: un segmento per riga con la newline in coda al
// segmento tradotto (comportamento reale dell'endpoint verificato sul campo:
// le righe vuote restano vuote, Google non inventa testo).
function gtxBody(q: string): unknown[] {
  if (mergeLines) return [[[(q.split('\n').map(translateFn).join(' ')), q, null, null, 3]], null, detectLang];
  const lines = q.split('\n');
  const segs = lines.map((ln, i) => {
    const t = ln.trim() ? translateFn(ln) : '';
    return [t + (i < lines.length - 1 ? '\n' : ''), ln, null, null, 3];
  });
  return [segs, null, detectLang];
}

const fakeFetch = async (input: unknown, init?: RequestInit): Promise<Response> => {
  const q = decodeURIComponent(/q=([^&]*)/.exec(String(init?.body ?? ''))?.[1] ?? '').replace(/\+/g, ' ');
  CALLS.push({ url: String(input), q });
  if (failAll) return new Response('boom', { status: 500 });
  return new Response(JSON.stringify(gtxBody(q)), { status: 200, headers: { 'content-type': 'application/json' } });
};

import { translateLines, lyricTranslateCacheReset, __setTranslateFetchForTests } from '../src/renderer/src/translateLyrics';

beforeEach(() => {
  store.clear();
  CALLS.length = 0;
  lyricTranslateCacheReset();
  __setTranslateFetchForTests(fakeFetch as never);
  translateFn = (s) => `IT:${s}`;
  detectLang = 'en';
  mergeLines = false;
  failAll = false;
});
afterEach(() => __setTranslateFetchForTests(null));

describe('translateLines — batch newline-joined', () => {
  it('righe allineate 1:1, vuote preservate, lingua rilevata', async () => {
    const lines = ['Is this the real life?', 'Is this just fantasy', '', 'No escape from reality'];
    const r = await translateLines(lines);
    expect(r).not.toBeNull();
    expect(r!.lines).toHaveLength(4);
    expect(r!.lines[0]).toBe('IT:Is this the real life?');
    expect(r!.lines[2]).toBe(''); // riga vuota resta vuota
    expect(r!.lang).toBe('en');
    expect(CALLS).toHaveLength(1); // un solo POST per un testo breve
    expect(CALLS[0].q).toBe(lines.join('\n'));
    expect(CALLS[0].url).toContain('tl=it');
    expect(CALLS[0].url).toContain('client=gtx');
  });

  it('solo righe vuote: nessuna rete, null', async () => {
    expect(await translateLines(['', '  ', ''])).toBeNull();
    expect(CALLS).toHaveLength(0);
  });

  it('cache: stesso testo non ripaga la rete', async () => {
    const lines = ['Hello world', 'Goodbye'];
    await translateLines(lines);
    expect(CALLS).toHaveLength(1);
    const again = await translateLines(lines);
    expect(again!.lines[0]).toBe('IT:Hello world');
    expect(CALLS).toHaveLength(1);
  });

  it('cache persistente: un modulo fresco (app riavviata) legge localStorage', async () => {
    const lines = ['Persistent line'];
    await translateLines(lines);
    expect(CALLS).toHaveLength(1);
    // La chiave è il contenuto, non il brano: la scrittura è in localStorage
    // e sopravvive al riavvio (la memoria è solo un acceleratore davanti).
    expect(store.get('mh-lyrtrans-cache-v2')).toBeTruthy();
    const r = await translateLines(lines);
    expect(r!.lines[0]).toBe('IT:Persistent line');
    expect(CALLS).toHaveLength(1); // nessuna nuova richiesta
  });

  it('testo diverso = chiave diversa: nessuna collisione tra brani', async () => {
    await translateLines(['Song A line']);
    await translateLines(['Song B line']);
    expect(CALLS).toHaveLength(2);
    expect((await translateLines(['Song A line']))!.lines[0]).toBe('IT:Song A line');
    expect(CALLS).toHaveLength(2);
  });

  it('testi lunghi: spezzati su bordo riga in più richieste', async () => {
    const long = 'x'.repeat(400);
    const lines = Array.from({ length: 30 }, (_, i) => `${long}${i}`); // ~12k caratteri totali
    const r = await translateLines(lines);
    expect(r).not.toBeNull();
    expect(r!.lines).toHaveLength(30);
    expect(CALLS.length).toBeGreaterThan(1);
    for (const c of CALLS) expect(c.q.length).toBeLessThanOrEqual(3500 + 401); // bordo riga: una riga può sforare da sola
    expect(r!.lines[0]).toBe(`IT:${long}0`);
  });
});

describe('translateLines — fallback e fallimenti', () => {
  it('conteggio righe anomalo: ripiega sulla traduzione per-riga', async () => {
    mergeLines = true; // il batch restituisce un blob unico: mismatch garantito
    const lines = ['Line one', 'Line two', 'Line three'];
    const r = await translateLines(lines);
    expect(r).not.toBeNull();
    expect(r!.lines).toHaveLength(3);
    expect(r!.lines[1]).toBe('IT:Line two');
    // 1 batch fallito + 3 righe singole (in parallelo a gruppi di 4)
    expect(CALLS.length).toBe(4);
  });

  it('rete giù: null e niente in cache (il retry riparte da zero)', async () => {
    failAll = true;
    expect(await translateLines(['Hello'])).toBeNull();
    expect(store.get('mh-lyrtrans-cache-v2') ?? '{}').toBe('{}');
    failAll = false;
    expect((await translateLines(['Hello']))!.lines[0]).toBe('IT:Hello');
  });

  it('righe vuote nel fallback per-riga non costano richieste', async () => {
    mergeLines = true;
    const lines = ['Line one', '', 'Line two'];
    const r = await translateLines(lines);
    expect(r!.lines[1]).toBe('');
    expect(r!.lines).toHaveLength(3);
    expect(CALLS.length).toBe(3); // batch + 2 righe non vuote
  });

  it('fallback tutto-o-niente: una riga fallita = niente cache, niente parziale', async () => {
    mergeLines = true;
    // Il batch va in mismatch → per-riga: la SECONDA richiesta singola fallisce
    let n = 0;
    __setTranslateFetchForTests((async (input: unknown, init?: RequestInit) => {
      const q = decodeURIComponent(/q=([^&]*)/.exec(String(init?.body ?? ''))?.[1] ?? '');
      CALLS.push({ url: String(input), q });
      n++;
      // batch (prima) ok-blob; poi per-riga: la seconda singola muore
      if (!q.includes('\n') && q === 'Line two') return new Response('x', { status: 429 });
      if (q.includes('\n')) return new Response(JSON.stringify(gtxBody(q)), { status: 200 });
      return new Response(JSON.stringify(gtxBody(q)), { status: 200 });
    }) as never);
    expect(await translateLines(['Line one', 'Line two', 'Line three'])).toBeNull();
    expect(store.get('mh-lyrtrans-cache-v2') ?? '{}').toBe('{}'); // mai cachare parziali
    expect(n).toBeGreaterThan(1);
  });
});

describe('translateLines — guardia anti-avvelenamento', () => {
  it('traduzione identica all’originale con lingua diversa: null, non cachata', async () => {
    translateFn = (s) => s; // "traduzione" che non traduce: sintomo di risposta fasulla
    detectLang = 'en';
    expect(await translateLines(['Hello beautiful world', 'Dancing in the moonlight'])).toBeNull();
    expect(store.get('mh-lyrtrans-cache-v2') ?? '{}').toBe('{}');
  });

  it('righe invarianti vere (nomi/adlib) non scattano se altre cambiano', async () => {
    translateFn = (s) => (s === 'ooh yeah' ? s : `IT:${s}`);
    const r = await translateLines(['ooh yeah', 'Dancing in the moonlight']);
    expect(r).not.toBeNull();
    expect(r!.lines[0]).toBe('ooh yeah');
    expect(r!.lines[1]).toBe('IT:Dancing in the moonlight');
  });

  it('testo già in italiano: lingua=target, la guardia non scatta mai', async () => {
    translateFn = (s) => s; // identità: corretto per un testo già italiano
    detectLang = 'it';
    const r = await translateLines(['Nel blu dipinto di blu', 'Felice di stare lassù']);
    expect(r).not.toBeNull();
    expect(r!.lang).toBe('it');
  });
});

describe('translateLines — target e casing', () => {
  it('target di default è italiano, sovrascrivibile', async () => {
    await translateLines(['Hello']);
    expect(CALLS[0].url).toContain('tl=it');
    await translateLines(['Hello'], 'fr');
    expect(CALLS[1].url).toContain('tl=fr');
  });

  it('la cache distingue le lingue ma un secondo lookup non rifetcha', async () => {
    await translateLines(['Hello'], 'fr');
    await translateLines(['Hello'], 'fr');
    expect(CALLS.filter((c) => c.url.includes('tl=fr'))).toHaveLength(1);
    expect(CALLS.filter((c) => c.url.includes('tl=it'))).toHaveLength(0);
  });
});
