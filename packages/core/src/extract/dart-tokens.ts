/** A Dart token. `value` is a string's content (`null` when it interpolates) or a number. */
export interface Token {
  type: 'ident' | 'number' | 'string' | 'punct';
  text: string;
  /** Offsets in the source: `[start, end)`. */
  start: number;
  end: number;
  line: number;
  value?: string | number | null;
}

export class DartSyntaxError extends Error {}

const PUNCT = [
  '...?',
  '...',
  '??=',
  '~/=',
  '>>>',
  '=>',
  '??',
  '?.',
  '==',
  '!=',
  '<=',
  '>=',
  '&&',
  '||',
  '~/',
  '+=',
  '-=',
  '*=',
  '/=',
  '..',
];

const OPENERS: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
const CLOSERS = new Set([')', ']', '}']);

/** Skips a string literal starting at `i` (its quote, or its `r` prefix); returns [end, value]. */
function readString(
  src: string,
  i: number,
  line: { n: number },
): [end: number, value: string | null] {
  let raw = false;
  if (src[i] === 'r') {
    raw = true;
    i++;
  }
  const quote = src[i] as string;
  const triple = src.startsWith(quote.repeat(3), i);
  const open = triple ? 3 : 1;
  const start = i + open;
  i = start;
  let interpolates = false;
  const startLine = line.n;
  for (;;) {
    if (i >= src.length) throw new DartSyntaxError(`unterminated string at line ${startLine}`);
    const c = src[i] as string;
    if (c === '\n') {
      if (!triple) throw new DartSyntaxError(`unterminated string at line ${startLine}`);
      line.n++;
    }
    if (c === '\\' && !raw) {
      if (src[i + 1] === '\n') line.n++;
      i += 2;
      continue;
    }
    if (c === '$' && !raw) {
      if (src[i + 1] === '{') {
        interpolates = true;
        i = skipInterpolation(src, i + 2, line);
        continue;
      }
      if (/[A-Za-z_]/.test(src[i + 1] ?? '')) interpolates = true;
    }
    if (c === quote && (!triple || src.startsWith(quote.repeat(3), i))) {
      return [i + open, interpolates ? null : src.slice(start, i)];
    }
    i++;
  }
}

/** Skips `${ ... }` (after its opening), with the strings and braces inside it. */
function skipInterpolation(src: string, i: number, line: { n: number }): number {
  let depth = 1;
  while (i < src.length) {
    const c = src[i] as string;
    if (c === '\n') line.n++;
    if (c === "'" || c === '"') {
      i = readString(src, i, line)[0];
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i + 1;
    i++;
  }
  throw new DartSyntaxError(`unterminated interpolation at line ${line.n}`);
}

/** Tokenizes Dart source: comments dropped, brackets checked, strings and numbers read. */
export function tokenizeDart(src: string): Token[] {
  const tokens: Token[] = [];
  const stack: { char: string; line: number }[] = [];
  const line = { n: 1 };
  let i = 0;
  while (i < src.length) {
    const c = src[i] as string;
    if (c === '\n') {
      line.n++;
      i++;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const startLine = line.n;
      let depth = 1;
      i += 2;
      while (depth > 0) {
        if (i >= src.length) throw new DartSyntaxError(`unterminated comment at line ${startLine}`);
        if (src[i] === '/' && src[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (src[i] === '*' && src[i + 1] === '/') {
          depth--;
          i += 2;
        } else {
          if (src[i] === '\n') line.n++;
          i++;
        }
      }
      continue;
    }
    const start = i;
    const startLine = line.n;
    if (
      c === "'" ||
      c === '"' ||
      ((c === 'r' || c === 'R') && /^r['"]/.test(src.slice(i, i + 2)))
    ) {
      const [end, value] = readString(src, i, line);
      tokens.push({
        type: 'string',
        text: src.slice(start, end),
        start,
        end,
        line: startLine,
        value,
      });
      i = end;
      continue;
    }
    const number =
      /^(?:0[xX][0-9a-fA-F][0-9a-fA-F_]*|(?:\d[\d_]*\.\d[\d_]*|\.\d[\d_]*|\d[\d_]*)(?:[eE][+-]?\d+)?)/.exec(
        src.slice(i, i + 40),
      );
    if (number && (/\d/.test(c) || (c === '.' && /\d/.test(src[i + 1] ?? '')))) {
      // `.5` after an identifier or a closing bracket is a member access, not a number.
      const prev = tokens[tokens.length - 1];
      const afterOperand =
        c === '.' &&
        prev !== undefined &&
        (prev.type === 'ident' || prev.type === 'number' || prev.text === ')' || prev.text === ']');
      if (!afterOperand) {
        const text = number[0];
        tokens.push({
          type: 'number',
          text,
          start,
          end: i + text.length,
          line: startLine,
          value: Number(text.replace(/_/g, '')),
        });
        i += text.length;
        continue;
      }
    }
    const ident = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(src.slice(i, i + 200));
    if (ident) {
      tokens.push({
        type: 'ident',
        text: ident[0],
        start,
        end: i + ident[0].length,
        line: startLine,
      });
      i += ident[0].length;
      continue;
    }
    const punct = PUNCT.find((p) => src.startsWith(p, i)) ?? c;
    if (OPENERS[punct]) stack.push({ char: punct, line: startLine });
    else if (CLOSERS.has(punct)) {
      const open = stack.pop();
      if (!open || OPENERS[open.char] !== punct) {
        throw new DartSyntaxError(`unbalanced '${punct}' at line ${startLine}`);
      }
    }
    tokens.push({ type: 'punct', text: punct, start, end: i + punct.length, line: startLine });
    i += punct.length;
  }
  const open = stack.pop();
  if (open) throw new DartSyntaxError(`unclosed '${open.char}' at line ${open.line}`);
  return tokens;
}
