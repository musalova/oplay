import { afterEach, describe, expect, it, vi } from 'vitest';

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
}

function audio(): HTMLAudioElement {
  return new FakeAudio() as unknown as HTMLAudioElement;
}

function inner(a: HTMLAudioElement): FakeAudio {
  return a as unknown as FakeAudio;
}

function stubDocument(): RetryListener[] {
  const listeners: RetryListener[] = [];
  vi.stubGlobal('document', {
    addEventListener: (type: string, listener: RetryListener) => {
      if (type === 'pointerdown') listeners.push(listener);
    },
  });
  return listeners;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('audioUnlock', () => {
  it('primeAudioUnlock non tocca il volume e pulisce il clip silenzioso', async () => {
    vi.resetModules();
    const m = await import('../src/renderer/src/audioUnlock');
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
    vi.resetModules();
    const m = await import('../src/renderer/src/audioUnlock');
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

  it('resilientPlay riprova lo stesso stream al primo gesto reale', async () => {
    vi.resetModules();
    const m = await import('../src/renderer/src/audioUnlock');
    const listeners = stubDocument();
    const a = audio();
    const f = inner(a);
    f.src = 'blob:stream';
    f.dataset.vid = 'vid1';
    f.playImpl = () => f.playCalls === 1
      ? Promise.reject(new DOMException('gesture required', 'NotAllowedError'))
      : Promise.resolve();

    m.resilientPlay(a, () => true);
    await flush();

    expect(listeners).toHaveLength(1);
    listeners[0]();
    expect(f.playCalls).toBe(2);
  });

  it('resilientPlay non riaccende l’audio se la riproduzione non è più voluta', async () => {
    vi.resetModules();
    const m = await import('../src/renderer/src/audioUnlock');
    const listeners = stubDocument();
    const a = audio();
    const f = inner(a);
    f.src = 'blob:stream';
    f.dataset.vid = 'vid1';
    f.playImpl = () => Promise.reject(new DOMException('gesture required', 'NotAllowedError'));

    m.resilientPlay(a, () => false);
    await flush();

    expect(listeners).toHaveLength(1);
    listeners[0]();
    expect(f.playCalls).toBe(1);
  });

  it('resilientPlay annulla il retry se lo stream è cambiato nel frattempo', async () => {
    vi.resetModules();
    const m = await import('../src/renderer/src/audioUnlock');
    const listeners = stubDocument();
    const a = audio();
    const f = inner(a);
    f.src = 'blob:stream';
    f.dataset.vid = 'vid1';
    f.playImpl = () => Promise.reject(new DOMException('gesture required', 'NotAllowedError'));

    m.resilientPlay(a, () => true);
    await flush();
    f.src = 'blob:altro-stream';
    listeners[0]();

    expect(f.playCalls).toBe(1);
  });
});
