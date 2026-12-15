// Catena di escalation risoluzione copertine — logica pura condivisa.
//
// Misurato sui video reali della libreria (dicembre 2026):
//   maxresdefault 1280×720 REALI sul 100% dei campioni — ma YouTube risponde
//   200 col PLACEHOLDER grigio 120×90 quando il video non ce l'ha: il 200 non
//   prova nulla, le dimensioni sì (vedi isYtPlaceholder in CoverImg).
//   sddefault/hqdefault sono 4:3 LETTERBOXATI (bande nere sopra/sotto che
//   finirebbero nel crop quadrato object-cover): mq 16:9 pulito resta
//   preferibile a parità di area. Ordine qualità per crop quadrato:
//   maxres (720² effettivi) → mq (180²) → hq (360² ma con bande) → default.
//
// Due famiglie di host:
//   · i.ytimg.com/vi/<id>/<qualita>.jpg — niente parametri dimensionali:
//     l'escalation è per nome file (maxresdefault).
//   · lh3.googleusercontent.com/…=w120-h120-… (YT Music, già quadrate):
//     w/h server-side — basta riscrivere il parametro (fino a w1080 sicuro,
//     stesso valore già provato in heroThumbUrl).

// Placeholder grigio servito da YouTube per le qualità mancanti: sempre 120×90.
export const YT_PLACEHOLDER_W = 120;
export const YT_PLACEHOLDER_H = 90;

const YT_QUALITIES = /\/(maxresdefault|sddefault|hqdefault|mqdefault|default)(?:\.|_live\.)/;

export function ytVidOf(src: string | null | undefined, videoId?: string): string | undefined {
  return /i\.ytimg\.com\/vi(?:_webp)?\/([^/?]+)\//.exec(src ?? '')?.[1]
    ?? (videoId && !videoId.includes(':') ? videoId : undefined);
}

// True se l'URL è una copertina YT Music con parametro dimensionale riscrivibile.
export function isGsThumb(src: string | null | undefined): boolean {
  return !!src && /w\d+-h\d+/.test(src);
}

// Copertina YT Music alla risoluzione richiesta (server-side, sempre quadrata).
export function gsThumbAt(src: string, side: number): string {
  return src.replace(/w\d+-h\d+/, `w${side}-h${side}`);
}

function ytAt(vid: string, q: string): string {
  return `https://i.ytimg.com/vi/${vid}/${q}.jpg`;
}

// Catena ordinata di URL da provare in sequenza (onError avanza di uno).
// large=false — liste/righe piccole (≤64px): mq prima di tutto, file 5-15KB,
// crop 180² ampiamente sufficiente a 3x DPI. large=true — NowPlaying, poster,
// hero, lockscreen: maxres prima (720² effettivi), poi mq, hq, default.
// Il primo elemento assoluto resta la cover del telefono se passata (vince
// sempre: funziona offline e a PC spento).
export function buildChain(src: string | null | undefined, videoId: string | undefined, opts: { large?: boolean; phoneCover?: string | null } = {}): string[] {
  const out: string[] = [];
  const push = (u: string | null | undefined) => { if (u && !out.includes(u)) out.push(u); };
  push(opts.phoneCover);
  const vid = ytVidOf(src, videoId);
  const cur = YT_QUALITIES.exec(src ?? '')?.[1];

  if (src && isGsThumb(src)) {
    if (opts.large) push(gsThumbAt(src, 1080));
    push(src);
    return out;
  }
  if (opts.large && vid) push(ytAt(vid, 'maxresdefault'));
  push(src);
  if (vid) {
    // mq prima di hq: 16:9 pulito senza bande nere 4:3 — vedi testa del file.
    for (const q of ['mqdefault', 'hqdefault', 'default']) {
      if (q !== cur) push(ytAt(vid, q));
    }
  }
  return out;
}
