// Fase 2.9 accessibilità — guardrail statico (niente render: parse leggero
// del JSX sorgente, come gli altri grep-test). Blocca le regressioni più
// comuni: un nuovo icon-button senza nome accessibile, un input senza label.
// Se un caso è davvero un'eccezione (es. input file nascosto pilotato da una
// label associata fuori dal file), va in ALLOWLIST con la motivazione —
// mai abbassare il test in silenzio.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// fileURLToPath, non .pathname: su Windows pathname è "/C:/…" e readFileSync fallisce.
const SRC = fileURLToPath(new URL('../src/renderer/src', import.meta.url));

const ALLOWLIST: { file: string; match: string; reason: string }[] = [
  // Nessuna eccezione al momento: ogni controllo ha un nome accessibile.
];

function tsxFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? tsxFiles(join(dir, e.name))
      : e.name.endsWith('.tsx') ? [join(dir, e.name)] : []);
}

// Fine del tag di apertura: salta stringhe, template literal (con ${}
// annidati) e graffe, così un `>` dentro un handler non chiude il tag.
function tagEnd(src: string, start: number): number {
  let i = start;
  // Ogni frame 'code' conta le SUE graffe: quello di un ${} parte da 1 e
  // si chiude quando torna a 0 (un contatore globale si confondeva coi
  // template literal dentro className={`… ${cond ? 'a' : 'b'}`}).
  const stack: { tpl: boolean; braces: number }[] = [{ tpl: false, braces: 0 }];
  while (i < src.length) {
    const c = src[i];
    const top = stack[stack.length - 1];
    if (top.tpl) {
      if (c === '\\') { i += 2; continue; }
      if (c === '`') { stack.pop(); i++; continue; }
      if (c === '$' && src[i + 1] === '{') { stack.push({ tpl: false, braces: 1 }); i += 2; continue; }
      i++; continue;
    }
    if (c === '"' || c === "'") {
      i++;
      while (i < src.length && src[i] !== c) { if (src[i] === '\\') i++; i++; }
      i++; continue;
    }
    if (c === '`') { stack.push({ tpl: true, braces: 0 }); i++; continue; }
    if (c === '{') top.braces++;
    else if (c === '}') { top.braces--; if (stack.length > 1 && top.braces === 0) stack.pop(); }
    else if (c === '>' && top.braces === 0 && stack.length === 1) return i;
    i++;
  }
  return src.length - 1;
}

// Contenuto interno di un <button>…</button> (o motion.button), con
// conteggio dell'annidamento per non fermarsi alla prima chiusura interna.
function innerOf(src: string, openEnd: number, tag: string): string {
  const open = new RegExp(`<${tag.replace('.', '\\.')}(?=[\\s>])`, 'g');
  const close = `</${tag}>`;
  let depth = 1;
  let i = openEnd + 1;
  while (i < src.length) {
    const nextClose = src.indexOf(close, i);
    if (nextClose < 0) return src.slice(openEnd + 1);
    open.lastIndex = i;
    const m = open.exec(src);
    if (m && m.index < nextClose) { depth++; i = m.index + m[0].length; continue; }
    depth--;
    if (depth === 0) return src.slice(openEnd + 1, nextClose);
    i = nextClose + close.length;
  }
  return src.slice(openEnd + 1);
}

// Testo visibile nel bottone: testo JSX fuori dai tag, stringhe letterali
// nelle espressioni ({cond ? 'Crea' : '…'}), o un'espressione-valore senza
// componenti ({label}, {p.name}). Un'espressione con sole icone
// ({cond ? <X/> : <Y/>}) NON conta: è un icon-button.
function hasVisibleText(inner: string): boolean {
  const noComments = inner.replace(/\{\/\*[\s\S]*?\*\/\}/g, ' ');
  // stringhe letterali con lettere (anche dentro template/ternari)
  for (const m of noComments.matchAll(/'([^'\\]*)'|"([^"\\]*)"|`([^`\\]*)`/g)) {
    const s = (m[1] ?? m[2] ?? m[3] ?? '').replace(/\$\{[^}]*\}/g, '');
    if (/[\p{L}]/u.test(s)) return true;
  }
  // rimuovi tag (componenti e HTML) ed espressioni: resta il testo JSX
  let rest = '';
  let i = 0;
  while (i < noComments.length) {
    const c = noComments[i];
    if (c === '<') { i = tagEnd(noComments, i) + 1; continue; }
    if (c === '{') {
      // espressione: se non contiene componenti, un identificatore/membro
      // ({label}, {p.name}, {n}) è testo renderizzato
      let depth = 0;
      const from = i;
      while (i < noComments.length) {
        if (noComments[i] === '{') depth++;
        else if (noComments[i] === '}' && --depth === 0) { i++; break; }
        i++;
      }
      const expr = noComments.slice(from + 1, i - 1);
      if (!/<[A-Za-z]/.test(expr) && /(^|[^\w$.])([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)/.test(expr)
        && !/^(true|false|null|undefined)$/.test(expr.trim())) return true;
      continue;
    }
    rest += c;
    i++;
  }
  return /[\p{L}\p{N}]/u.test(rest);
}

const lineOf = (src: string, idx: number) => src.slice(0, idx).split('\n').length;
const rel = (f: string) => f.slice(SRC.length + 1);

function violations(): string[] {
  const out: string[] = [];
  for (const file of tsxFiles(SRC)) {
    const src = readFileSync(file, 'utf8');
    const allowed = (snippet: string) =>
      ALLOWLIST.some((a) => rel(file) === a.file && snippet.includes(a.match));

    for (const m of src.matchAll(/<(motion\.button|button)(?=[\s>])/g)) {
      const end = tagEnd(src, m.index);
      const openTag = src.slice(m.index, end + 1);
      if (/\baria-label(ledby)?\s*=/.test(openTag)) continue;
      if (hasVisibleText(innerOf(src, end, m[1]))) continue;
      if (allowed(openTag)) continue;
      out.push(`${rel(file)}:${lineOf(src, m.index)} icon-button senza aria-label né testo visibile`);
    }

    for (const m of src.matchAll(/<(input|select|textarea)(?=[\s>])/g)) {
      const end = tagEnd(src, m.index);
      const openTag = src.slice(m.index, end + 1);
      if (/type\s*=\s*["']hidden["']/.test(openTag)) continue;
      if (/\baria-label(ledby)?\s*=/.test(openTag)) continue;
      const id = openTag.match(/\bid\s*=\s*["']([^"']+)["']/)?.[1];
      if (id && new RegExp(`htmlFor\\s*=\\s*["']${id}["']`).test(src)) continue;
      // label che avvolge il controllo: ultimo <label> prima, senza chiusura in mezzo
      const before = src.slice(0, m.index);
      if (before.lastIndexOf('<label') > before.lastIndexOf('</label>')) continue;
      if (allowed(openTag)) continue;
      out.push(`${rel(file)}:${lineOf(src, m.index)} <${m[1]}> senza label/aria-label (placeholder non conta)`);
    }
  }
  return out;
}

describe('accessibilità (Fase 2.9)', () => {
  it('ogni icon-button ha aria-label e ogni input/select ha una label', () => {
    expect(violations()).toEqual([]);
  });

  it('il focus trap è un hook condiviso usato dai dialog/overlay', () => {
    const hook = readFileSync(join(SRC, 'components/useFocusTrap.ts'), 'utf8');
    expect(hook).toContain('Escape');
    expect(hook).toContain("'Tab'");
    for (const f of ['TrackMenu', 'SleepTimer', 'EqPanel', 'QueuePanel', 'QrScanner', 'NowPlaying', 'Sidebar']) {
      const src = readFileSync(join(SRC, `components/${f}.tsx`), 'utf8');
      expect(src, f).toContain('useFocusTrap');
    }
  });

  it('seek e volume annunciano il valore in tempo/percentuale', () => {
    for (const f of ['PlayerBar', 'NowPlaying']) {
      const src = readFileSync(join(SRC, `components/${f}.tsx`), 'utf8');
      expect(src, f).toContain('aria-valuetext');
      expect(src, f).toContain('aria-valuenow');
    }
  });

  it('focus-visible globale unico, solo da tastiera', () => {
    const css = readFileSync(join(SRC, 'index.css'), 'utf8');
    expect(css).toMatch(/button:focus-visible, input:focus-visible, select:focus-visible/);
    expect(css).not.toMatch(/(^|\n)\s*(button|input|select|a):focus\s*\{/);
  });
});
