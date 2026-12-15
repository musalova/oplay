import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';

type RetryListener = () => void;

class FakeAudio {
  src = '';
  volume = 0.35;
  paused = true;
  dataset: Record<string, string | undefined> = {};
  playCalls = 0;
  pauseCalls = 0;
  loadCalls = 0;
  playImpl: () => Promise<void> = () => Promise.resolve();

  play(): Promise<void> {
    this.playCalls += 1;
    this.paused = false; // come un elemento vero: play() avvia la riproduzione
    return this.playImpl();
  }

  pause(): void {
    this.pauseCalls += 1;
    this.paused = true;
  }

  load(): void {
    this.loadCalls += 1;
  }

  removeAttribute(name: string): void {
    if (name === 'src') this.src = '';
  }

  addEventListener(): void {}
}

function deferred() {
  let resolve: () => void = () => undefined;
  let reject: (e: unknown) => void = () => undefined;
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function audio(): HTMLAudioElement {
  return new FakeAudio() as unknown as HTMLAudioElement;
}

function inner(a: HTMLAudioElement): FakeAudio {
  return a as unknown as FakeAudio;
}

interface DocStub {
  listeners: Map<string, RetryListener[]>;
  removed: string[];
}

function stubDocument(): DocStub {
  const listeners = new Map<string, RetryListener[]>();
  const removed: string[] = [];
  vi.stubGlobal('document', {
    addEventListener: (type: string, listener: RetryListener) => {
      const arr = listeners.get(type) ?? [];
      arr.push(listener);
      listeners.set(type, arr);
    },
    removeEventListener: (type: string, listener: RetryListener) => {
      removed.push(type);
      const arr = listeners.get(type) ?? [];
      const i = arr.indexOf(listener);
      if (i >= 0) arr.splice(i, 1);
    },
    createElement: () => ({ canPlayType: () => '' }),
  });
  return { listeners, removed };
}

vi.mock('../src/renderer/src/equalizer', () => ({ eqResume: vi.fn() }));

async function load() {
  vi.resetModules();
  const m = await import('../src/renderer/src/audioUnlock');
  const eq = await import('../src/renderer/src/equalizer');
  return { m, eqResume: eq.eqResume as unknown as Mock };
}

function stubIphone(): void {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15', platform: 'iPhone', maxTouchPoints: 5 });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('audioUnlock', () => {
  it('primeAudioUnlock non tocca il volume e pulisce il clip silenzioso', async () => {
    const { m } = await load();
    const a = audio();
    const f = inner(a);
    const d = deferred();
    f.playImpl = () => d.promise;

    m.registerAudioElement(a);
    m.primeAudioUnlock();

    expect(f.src.startsWith('data:audio/wav;base64,')).toBe(true);
    expect(f.volume).toBe(0.35);

    d.resolve();
    await flush();

    expect(f.volume).toBe(0.35);
    expect(f.src).toBe('');
    expect(f.pauseCalls).toBe(1);
    expect(f.loadCalls).toBe(1);
  });

  it('se il brano vero vince la race, lo sblocco resta valido e non cancella lo stream', async () => {
    const { m } = await load();
    const a = audio();
    const f = inner(a);
    const d = deferred();
    f.playImpl = () => d.promise;

    m.registerAudioElement(a);
    m.primeAudioUnlock();
    f.src = 'blob:brano-vero';
    d.resolve();
    await flush();

    expect(f.src).toBe('blob:brano-vero');
    expect(f.pauseCalls).toBe(0);
    expect(f.loadCalls).toBe(0);

    // Il silent play ha sbloccato davvero l'elemento: un prime successivo non
    // deve riscrivere di nuovo lo src nemmeno dopo che il brano è stato scaricato.
    f.src = '';
    m.primeAudioUnlock();
    expect(f.src).toBe('');
  });

  it('su iPhone prima SOLO il primo elemento: un play su els[1] interromperebbe els[0]', async () => {
    stubIphone();
    const { m } = await load();
    const a0 = audio();
    const a1 = audio();
    m.registerAudioElement(a0);
    m.registerAudioElement(a1);

    m.primeAudioUnlock();

    expect(inner(a0).src.startsWith('data:audio/wav;base64,')).toBe(true);
    expect(inner(a1).src).toBe(''); // intatto
    expect(inner(a1).playCalls).toBe(0);
  });

  it('fuori iOS prima entrambi gli elementi del crossfade', async () => {
    const { m } = await load();
    const a0 = audio();
    const a1 = audio();
    m.registerAudioElement(a0);
    m.registerAudioElement(a1);

    m.primeAudioUnlock();

    expect(inner(a0).src.startsWith('data:audio/wav;base64,')).toBe(true);
    expect(inner(a1).src.startsWith('data:audio/wav;base64,')).toBe(true);
  });

  it('targetVid diverso: il boot-restore/cambio traccia viene primato anche con vid e src presenti', async () => {
    const { m } = await load();
    const a = audio();
    const f = inner(a);
    f.dataset.vid = 'old';
    f.src = 'blob:vecchio';
    m.registerAudioElement(a);

    m.primeAudioUnlock({ targetVid: 'new' });
    expect(f.src.startsWith('data:audio/wav;base64,')).toBe(true);
  });

  it('stesso targetVid già caricato: non sovrascrive src né posizione', async () => {
    const { m } = await load();
    const a = audio();
    const f = inner(a);
    f.dataset.vid = 'same';
    f.src = 'blob:stream';
    m.registerAudioElement(a);

    m.primeAudioUnlock({ targetVid: 'same' });
    expect(f.src).toBe('blob:stream');
    expect(f.playCalls).toBe(0);
  });

  it('resume: brano in pausa riparte in linea nel gesto senza sovrascrivere src', async () => {
    const { m } = await load();
    const a = audio();
    const f = inner(a);
    f.dataset.vid = 'vid1';
    f.src = 'blob:stream';
    m.registerAudioElement(a);

    m.primeAudioUnlock({ resume: true });
    expect(f.playCalls).toBe(1);
    expect(f.src).toBe('blob:stream');
    await flush();
    // E una seconda chiamata non replica il play (elemento ormai sbloccato)
    m.primeAudioUnlock({ resume: true });
    expect(f.playCalls).toBe(1);
  });

  it('isPrimingAudio: vero durante il clip, falso appena arriva lo src vero e dopo il cleanup', async () => {
    const { m } = await load();
    const a = audio();
    const f = inner(a);
    const d = deferred();
    f.playImpl = () => d.promise;
    m.registerAudioElement(a);

    expect(m.isPrimingAudio(a)).toBe(false);
    m.primeAudioUnlock();
    expect(m.isPrimingAudio(a)).toBe(true);

    // Lo src vero arriva prima della risoluzione del play: subito non-priming
    f.src = 'blob:vero';
    expect(m.isPrimingAudio(a)).toBe(false);

    d.resolve();
    await flush();
    expect(m.isPrimingAudio(a)).toBe(false);
  });

  it('isPrimingAudio: falso dopo il cleanup del clip silenzioso', async () => {
    const { m } = await load();
    const a = audio();
    const f = inner(a);
    const d = deferred();
    f.playImpl = () => d.promise;
    m.registerAudioElement(a);

    m.primeAudioUnlock();
    expect(m.isPrimingAudio(a)).toBe(true);
    d.resolve();
    await flush();
    expect(f.src).toBe(''); // clip pulito
    expect(m.isPrimingAudio(a)).toBe(false);
  });

  it('resilientPlay riprova lo stesso stream al primo gesto reale', async () => {
    const { m } = await load();
    const doc = stubDocument();
    const a = audio();
    const f = inner(a);
    f.src = 'blob:stream';
    f.dataset.vid = 'vid1';
    f.playImpl = () => f.playCalls === 1
      ? Promise.reject(new DOMException('gesture required', 'NotAllowedError'))
      : Promise.resolve();

    m.resilientPlay(a, () => true);
    await flush();

    expect(doc.listeners.get('pointerdown')).toHaveLength(1);
    doc.listeners.get('pointerdown')![0]();
    expect(f.playCalls).toBe(2);
  });

  it('iOS: pointerdown ancora rifiutato, listener armati, touchend sblocca e rimuove tutto', async () => {
    const { m } = await load();
    const doc = stubDocument();
    const a = audio();
    const f = inner(a);
    f.src = 'blob:stream';
    f.dataset.vid = 'vid1';
    // 1° play (diretto) rifiutato, 2° (pointerdown) rifiutato, 3° (touchend) ok
    f.playImpl = () => f.playCalls <= 2
      ? Promise.reject(new DOMException('gesture required', 'NotAllowedError'))
      : Promise.resolve();

    m.resilientPlay(a, () => true);
    await flush();
    for (const ev of ['touchend', 'click', 'keydown', 'pointerdown']) {
      expect(doc.listeners.get(ev)).toHaveLength(1);
    }

    doc.listeners.get('pointerdown')![0](); // rifiutato di nuovo
    await flush();
    expect(f.playCalls).toBe(2);
    // I listener RESTANO armati (niente once)
    expect(doc.listeners.get('touchend')).toHaveLength(1);
    expect(doc.listeners.get('click')).toHaveLength(1);

    doc.listeners.get('touchend')![0](); // questo va a buon fine
    await flush();
    expect(f.playCalls).toBe(3);
    // Successo: cleanup di TUTTI i gesti
    for (const ev of ['touchend', 'click', 'keydown', 'pointerdown']) {
      expect(doc.listeners.get(ev) ?? []).toHaveLength(0);
    }
  });

  it('resilientPlay non riaccende l’audio se la riproduzione non è più voluta', async () => {
    const { m } = await load();
    const doc = stubDocument();
    const a = audio();
    const f = inner(a);
    f.src = 'blob:stream';
    f.dataset.vid = 'vid1';
    f.playImpl = () => Promise.reject(new DOMException('gesture required', 'NotAllowedError'));

    m.resilientPlay(a, () => false);
    await flush();

    doc.listeners.get('pointerdown')![0]();
    expect(f.playCalls).toBe(1);
    // E i listener sono stati rimossi: niente retry infinito
    expect(doc.listeners.get('click') ?? []).toHaveLength(0);
  });

  it('resilientPlay annulla il retry se lo stream è cambiato nel frattempo', async () => {
    const { m } = await load();
    const doc = stubDocument();
    const a = audio();
    const f = inner(a);
    f.src = 'blob:stream';
    f.dataset.vid = 'vid1';
    f.playImpl = () => Promise.reject(new DOMException('gesture required', 'NotAllowedError'));

    m.resilientPlay(a, () => true);
    await flush();
    f.src = 'blob:altro-stream';
    doc.listeners.get('pointerdown')![0]();

    expect(f.playCalls).toBe(1);
    expect(doc.listeners.get('touchend') ?? []).toHaveLength(0);
  });

  it('resilientPlay esce subito sul clip silenzioso di priming', async () => {
    const { m } = await load();
    const a = audio();
    const f = inner(a);
    const d = deferred();
    f.playImpl = () => d.promise;
    m.registerAudioElement(a);
    m.primeAudioUnlock();
    expect(m.isPrimingAudio(a)).toBe(true);

    const calls = f.playCalls;
    m.resilientPlay(a);
    expect(f.playCalls).toBe(calls); // nessun play aggiuntivo
  });

  it('eqResume invocato in primeAudioUnlock e resilientPlay', async () => {
    const { m, eqResume } = await load();
    stubDocument();
    const a = audio();
    const f = inner(a);
    f.src = 'blob:stream';
    m.registerAudioElement(a);

    m.primeAudioUnlock();
    expect(eqResume).toHaveBeenCalled();
    const n = eqResume.mock.calls.length;
    // Elemento NON in priming (src vero già caricato): resilientPlay deve invocare eqResume
    const b = audio();
    inner(b).src = 'blob:stream';
    inner(b).dataset.vid = 'vid1';
    m.resilientPlay(b);
    expect(eqResume.mock.calls.length).toBeGreaterThan(n);
  });

  it('un nuovo resilientPlay disarma i listener del precedente', async () => {
    const { m } = await load();
    const doc = stubDocument();
    const a = audio();
    const f = inner(a);
    f.src = 'blob:stream';
    f.dataset.vid = 'vid1';
    f.playImpl = () => Promise.reject(new DOMException('gesture required', 'NotAllowedError'));

    m.resilientPlay(a, () => true);
    await flush();
    expect(doc.listeners.get('pointerdown')).toHaveLength(1);
    // Secondo play (cambio stream): il retry del primo muore
    f.src = 'blob:stream2';
    f.dataset.vid = 'vid2';
    m.resilientPlay(a, () => true);
    await flush();
    // Solo i listener del secondo restano (il cleanup del primo li ha tolti)
    expect(doc.listeners.get('pointerdown')).toHaveLength(1);
  });
});
