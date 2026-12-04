import { alphaBlend, fromArgb32, opacityToAlpha, type Rgba, toHex } from './color.js';
import { DartSyntaxError, type Token, tokenizeDart } from './dart-tokens.js';
import { ItemCollector, type ItemDraft } from './inventory.js';

type Value = { k: 'num'; v: number } | { k: 'str'; v: string } | { k: 'color'; c: Rgba } | null;
type Range = [start: number, end: number];
type AssignmentValues = Map<string, Value>;

interface Seg {
  name: string;
  start: number;
  /** Token range inside the parentheses, when the segment is a call. */
  args?: [start: number, end: number] | undefined;
}

interface Chain {
  segs: Seg[];
  /** Index of the first token after the chain. */
  end: number;
}

interface Arg {
  name?: string;
  /** The expression's token range. */
  start: number;
  end: number;
}

/** A named argument and where to read it. */
interface FontArg extends Arg {
  f: SourceFile;
  scope: Member | undefined;
}

interface Member {
  className?: string | undefined;
  /** `Class.name` for a factory or named constructor, else the name. */
  qname: string;
  name: string;
  mods: string[];
  kind: 'field' | 'func';
  /** Token range of the whole member. */
  start: number;
  end: number;
  init?: [number, number];
  params?: [number, number];
  /** Local variables of a function: the name's initializer. */
  locals: Map<string, [number, number]>;
  /** Names that stand for no one value here: parameters, and locals that can be assigned again. */
  shadow: Set<string>;
  body?: { start: number; reassigned: Set<string> };
}

interface ClassInfo {
  name: string;
  superName?: string | undefined;
  line: number;
  members: Member[];
}

interface SourceFile {
  path: string;
  src: string;
  tokens: Token[];
  /** For an opening bracket, the index of its closing one. */
  pair: Int32Array;
  members: Member[];
  classes: ClassInfo[];
  /** Imports and exports both participate in the unprefixed lookup heuristic. */
  imports: string[];
  exports: string[];
  prefixes: Map<string, string[]>;
}

interface ConstEntry {
  file: SourceFile;
  member: Member;
  key: string;
  state: 'new' | 'running' | 'done';
  value: Value;
}

interface ThemeClass {
  file: SourceFile;
  colorFields: Set<string>;
}

const MODIFIERS = new Set(['abstract', 'base', 'final', 'sealed', 'interface']);
const CONTAINERS = new Set(['class', 'mixin', 'extension', 'enum']);
const WIDGETS = new Set(['StatelessWidget', 'StatefulWidget']);
const FONT_KEYS = ['fontSize', 'fontWeight', 'fontFamily', 'height', 'letterSpacing'];
const FAMILY_NAME = /font|family/i;
const WEIGHTS: Record<string, number> = {
  w100: 100,
  w200: 200,
  w300: 300,
  w400: 400,
  w500: 500,
  w600: 600,
  w700: 700,
  w800: 800,
  w900: 900,
  normal: 400,
  bold: 700,
};

/** Where the scanner's work is gathered: every file's structure first, so constants resolve across files. */
export class DartScanner {
  private readonly files: SourceFile[] = [];
  private readonly consts = new Map<string, ConstEntry[]>();
  private readonly themeClasses = new Map<string, ThemeClass[]>();
  readonly skipped: { file: string; reason: string }[] = [];

  /** Reads a file's structure; a file that does not parse is skipped. */
  add(path: string, src: string): void {
    try {
      const tokens = tokenizeDart(src);
      const file: SourceFile = {
        path,
        src,
        tokens,
        pair: pairBrackets(tokens),
        members: [],
        classes: [],
        imports: [],
        exports: [],
        prefixes: new Map(),
      };
      // Every declaration ends with `;` or `}`: a file that ends otherwise was cut.
      const last = tokens[tokens.length - 1];
      if (last && last.text !== ';' && last.text !== '}') {
        throw new DartSyntaxError(`ends in the middle of a declaration, at line ${last.line}`);
      }
      readImports(file);
      this.scanMembers(file, 0, tokens.length, undefined);
      for (const m of file.members) {
        if (m.params) for (const name of this.paramNames(file, m.params, true)) m.shadow.add(name);
      }
      this.files.push(file);
    } catch (error) {
      // A file cut short can break the structure reader in ways the tokenizer did not see.
      const reason = error instanceof DartSyntaxError ? error.message : 'unexpected structure';
      this.skipped.push({ file: path, reason: `not parsable as Dart: ${reason}` });
    }
  }

  /** Lists the items of every file added. */
  collect(into: ItemCollector): void {
    for (const file of this.files) {
      for (const cls of file.classes) {
        if (cls.superName === 'ThemeExtension' || cls.name.endsWith('Tokens')) {
          const colorFields = new Set(
            cls.members.flatMap((member) => colorFieldNames(file, member)),
          );
          const classes = this.themeClasses.get(cls.name) ?? [];
          classes.push({ file, colorFields });
          this.themeClasses.set(cls.name, classes);
        }
      }
    }
    for (const file of this.files) this.registerConsts(file);
    for (const file of this.files) {
      // A file's items join the others only once it has been read whole.
      const own = new ItemCollector();
      try {
        this.scanFile(file, own);
      } catch {
        this.skipped.push({
          file: file.path,
          reason: 'not parsable as Dart: unexpected structure',
        });
        continue;
      }
      into.merge(own);
    }
  }

  // ---------------------------------------------------------------- structure

  private scanMembers(f: SourceFile, start: number, end: number, className?: string): void {
    const { tokens: t, pair } = f;
    let i = start;
    while (i < end) {
      const first = t[i] as Token;
      if (first.text === '@') {
        i++;
        while (i < end && (t[i] as Token).type === 'ident') {
          i++;
          if ((t[i] as Token)?.text === '.') i++;
          else break;
        }
        if ((t[i] as Token)?.text === '(') i = (pair[i] as number) + 1;
        continue;
      }
      // A container: class, mixin, extension, enum, after its modifiers.
      let k = i;
      while (
        k < end &&
        MODIFIERS.has((t[k] as Token).text) &&
        (t[k + 1] as Token)?.type === 'ident'
      )
        k++;
      if ((t[k] as Token).text === 'mixin' && (t[k + 1] as Token)?.text === 'class') k++;
      const keyword = t[k] as Token;
      if (CONTAINERS.has(keyword.text) && (t[k + 1] as Token)?.type === 'ident') {
        i = this.scanContainer(f, k, end);
        continue;
      }
      i = this.scanMember(f, i, end, className);
    }
  }

  private scanContainer(f: SourceFile, k: number, limit: number): number {
    const { tokens: t, pair } = f;
    const name = (t[k + 1] as Token).text;
    let j = k + 2;
    let angle = 0;
    let superName: string | undefined;
    while (j < limit && (t[j] as Token).text !== '{' && (t[j] as Token).text !== ';') {
      const tok = t[j] as Token;
      if (tok.text === '<') angle++;
      else if (tok.text === '>') angle--;
      else if (tok.text === '(' || tok.text === '[') {
        j = (pair[j] as number) + 1;
        continue;
      } else if (tok.text === 'extends' && angle === 0 && superName === undefined) {
        let n = j + 1;
        if ((t[n] as Token | undefined)?.type === 'ident') {
          let last = (t[n] as Token).text;
          while ((t[n + 1] as Token)?.text === '.' && (t[n + 2] as Token)?.type === 'ident') {
            n += 2;
            last = (t[n] as Token).text;
          }
          superName = last;
        }
      }
      j++;
    }
    if (j >= limit || (t[j] as Token).text === ';') return j + 1;
    const close = pair[j] as number;
    const info: ClassInfo = { name, superName, line: (t[k] as Token).line, members: [] };
    f.classes.push(info);
    const before = f.members.length;
    this.scanMembers(f, j + 1, close, name);
    info.members = f.members.slice(before);
    return close + 1;
  }

  private scanMember(f: SourceFile, i: number, limit: number, className?: string): number {
    const { tokens: t, pair } = f;
    const make = (
      partial: Partial<Member> & { name: string; end: number; kind: Member['kind'] },
    ) => {
      const member: Member = {
        className,
        qname: partial.name,
        mods: [],
        start: i,
        locals: new Map(),
        shadow: new Set(),
        ...partial,
      };
      f.members.push(member);
      return member;
    };
    const untilSemicolon = (marker: number): number => {
      let j = marker + 1;
      while (j < limit && (t[j] as Token).text !== ';') {
        const token = t[j] as Token;
        const previous = t[j - 1] as Token;
        if (token.type === 'ident') {
          const next = t[j + 1]?.text;
          // A new name after an operand needs a separator. Dart also tokenizes word
          // operators and parts of function types and closures as identifiers.
          const afterOperand =
            previous.type === 'punct'
              ? [')', ']', '}'].includes(previous.text)
              : !['as', 'await', 'const', 'extends', 'is', 'new', 'throw'].includes(previous.text);
          const continuesExpression =
            ['as', 'extends', 'is'].includes(token.text) ||
            (token.text === 'Function' && (next === '(' || next === '<')) ||
            ((token.text === 'async' || token.text === 'sync') &&
              (next === '=>' || next === '{' || next === '*'));
          // A type parameter can follow an annotation, then a bound or the end of the parameter.
          const typeParameter = next === 'extends' || next === ',' || next === '>';
          if (afterOperand && !continuesExpression && !typeParameter) {
            throw new DartSyntaxError(`missing ';' before declaration, at line ${token.line}`);
          }
        }
        j = ['(', '[', '{'].includes(token.text) ? (pair[j] as number) + 1 : j + 1;
      }
      if (j >= limit) {
        const { line } = t[marker] as Token;
        throw new DartSyntaxError(`ends in the middle of a declaration, at line ${line}`);
      }
      return j;
    };
    const mods = (nameIdx: number) =>
      t
        .slice(i, nameIdx)
        .filter((x) => x.type === 'ident')
        .map((x) => x.text);
    let j = i;
    while (j < limit) {
      const tok = t[j] as Token;
      const prev = t[j - 1] as Token | undefined;
      // Recognize the signature before skipping `[...]` exposes `=` as a field initializer.
      const indexAssignment =
        tok.text === '[' &&
        prev?.text === 'operator' &&
        t[j + 1]?.text === ']' &&
        t[j + 2]?.text === '=' &&
        t[j + 3]?.text === '(';
      if ((tok.text === '(' && j > i) || indexAssignment) {
        const nameIdx = indexAssignment ? j : j - 1;
        const name = indexAssignment ? '[]=' : (prev as Token).text;
        const dotted = t[nameIdx - 1]?.text === '.' && nameIdx - 2 >= i;
        const qname = dotted ? `${(t[nameIdx - 2] as Token).text}.${name}` : name;
        const open = indexAssignment ? j + 3 : j;
        const close = pair[open] as number;
        let k = close + 1;
        let end = limit;
        let bodyStart = k;
        while (k < limit) {
          const x = t[k] as Token;
          if (x.text === '=>') {
            end = untilSemicolon(k) + 1;
            bodyStart = k + 1;
            break;
          }
          if (x.text === '{') {
            end = (pair[k] as number) + 1;
            bodyStart = k + 1;
            break;
          }
          if (x.text === ';') {
            end = k + 1;
            break;
          }
          k = ['(', '['].includes(x.text) ? (pair[k] as number) + 1 : k + 1;
        }
        const member = make({
          name,
          qname,
          kind: 'func',
          mods: mods(dotted ? nameIdx - 2 : nameIdx),
          params: [open + 1, close],
          end,
        });
        collectLocals(f, member, bodyStart, end);
        return end;
      }
      if (tok.text === '=') {
        const end = untilSemicolon(j);
        make({
          name: (prev as Token).text,
          kind: 'field',
          mods: mods(j - 1),
          init: [j + 1, end],
          end: end + 1,
        });
        return end + 1;
      }
      if (tok.text === '=>') {
        const end = untilSemicolon(j) + 1;
        make({ name: (prev as Token).text, kind: 'func', mods: mods(j - 1), end });
        return end;
      }
      if (tok.text === '{') {
        const end = (pair[j] as number) + 1;
        const member = make({ name: (prev as Token).text, kind: 'func', mods: mods(j - 1), end });
        collectLocals(f, member, j + 1, end);
        return end;
      }
      if (tok.text === ';') {
        if (className && prev?.type === 'ident') {
          make({ name: prev.text, kind: 'field', mods: mods(j - 1), end: j + 1 });
        }
        return j + 1;
      }
      j = tok.text === '[' ? (pair[j] as number) + 1 : j + 1;
    }
    return limit;
  }

  // ---------------------------------------------------------------- values

  /** The constant a name stands for, in the file that reads it: its own, an imported one, any. */
  private constEntry(f: SourceFile, key: string): ConstEntry | undefined {
    const entries = this.consts.get(key);
    if (!entries) return undefined;
    return (
      entries.find((e) => e.file === f) ??
      entries.find((e) => f.imports.some((uri) => importMatches(f.path, uri, e.file.path))) ??
      (entries[0] as ConstEntry)
    );
  }

  private prefixedConstEntry(f: SourceFile, uris: string[], key: string): ConstEntry | undefined {
    const entries = this.consts.get(key);
    return entries && this.importedEntry(f, uris, entries);
  }

  private importedEntry<T extends { file: SourceFile }>(
    f: SourceFile,
    uris: string[],
    entries: T[],
  ): T | undefined {
    const directlyImported = (file: SourceFile) =>
      uris.some((uri) => importMatches(f.path, uri, file.path));
    const direct = entries.find((e) => directlyImported(e.file));
    if (direct) return direct;

    const libraries = this.files.filter(directlyImported);
    const seen = new Set(libraries);
    // Follow exports from each library, including through barrels that export one another.
    for (const library of libraries) {
      if (library.exports.length === 0) continue;
      for (const file of this.files) {
        if (seen.has(file)) continue;
        if (library.exports.some((uri) => importMatches(library.path, uri, file.path))) {
          const entry = entries.find((e) => e.file === file);
          if (entry) return entry;
          seen.add(file);
          libraries.push(file);
        }
      }
    }
    return undefined;
  }

  private registerConsts(file: SourceFile): void {
    for (const member of file.members) {
      if (member.kind !== 'field' || !member.init) continue;
      const constant = member.mods.includes('const') || member.mods.includes('final');
      if (!constant || (member.className !== undefined && !member.mods.includes('static')))
        continue;
      const key = member.className ? `${member.className}.${member.name}` : member.name;
      const entry: ConstEntry = { file, member, key, state: 'new', value: null };
      this.consts.set(key, [...(this.consts.get(key) ?? []), entry]);
    }
  }

  private memberAt(f: SourceFile, index: number): Member | undefined {
    let found: Member | undefined;
    for (const m of f.members) {
      if (m.start <= index && index < m.end && (!found || m.start >= found.start)) found = m;
    }
    return found;
  }

  private resolveConst(entry: ConstEntry): Value {
    if (entry.state === 'done') return entry.value;
    if (entry.state === 'running') return null;
    entry.state = 'running';
    const [s, e] = entry.member.init as [number, number];
    entry.value = this.evalRange(entry.file, s, e, entry.member);
    entry.state = 'done';
    return entry.value;
  }

  private lookup(
    f: SourceFile,
    names: string[],
    scope: Member | undefined,
    at: number,
    assignmentValues: AssignmentValues | undefined,
  ): Value {
    const imports = names.length > 1 ? f.prefixes.get(names[0] as string) : undefined;
    if (imports) {
      if (names.length > 3) return null;
      // The key after the prefix names either a top-level constant or an explicit class member.
      const entry = this.prefixedConstEntry(f, imports, names.slice(1).join('.'));
      return entry ? this.resolveConst(entry) : null;
    }
    if (names.length === 1) {
      const name = names[0] as string;
      const body = scope?.body;
      // Initializers of branch-local aliases also need to be read in their own block.
      const useFlow =
        body && (body.reassigned.has(name) || (assignmentValues && scope.locals.has(name)));
      if (useFlow) {
        const writes = localWritesAt(f, body.start, scope.end - 1, name, at);
        if (writes !== undefined) {
          const values = assignmentValues ?? new Map();
          let known: Exclude<Value, null> | undefined;
          for (const range of writes) {
            const value = this.evalLocal(f, scope, range, values);
            if (!value || (known && !sameValue(known, value))) return null;
            known = value;
          }
          return known ?? null;
        }
      }
      if (scope?.shadow.has(name) && !scope.locals.has(name)) return null;
      const local = useFlow ? undefined : scope?.locals.get(name);
      if (local) return this.evalLocal(f, scope, local);
      const entry =
        (scope?.className && this.constEntry(f, `${scope.className}.${name}`)) ||
        this.constEntry(f, name);
      return entry ? this.resolveConst(entry) : null;
    }
    if (names.length === 2) {
      const entry = this.constEntry(f, names.join('.'));
      return entry ? this.resolveConst(entry) : null;
    }
    return null;
  }

  private readonly localsRunning = new Set<string>();

  private evalLocal(
    f: SourceFile,
    scope: Member | undefined,
    [start, end]: Range,
    assignmentValues?: AssignmentValues,
  ): Value {
    const key = `${f.path}#${start}`;
    const cached = assignmentValues?.get(key);
    if (cached !== undefined) return cached;
    if (this.localsRunning.has(key)) return null;
    this.localsRunning.add(key);
    try {
      const value = this.evalRange(f, start, end, scope, assignmentValues);
      // Separate branches can depend on the same earlier assignment.
      assignmentValues?.set(key, value);
      return value;
    } finally {
      this.localsRunning.delete(key);
    }
  }

  private parseChain(f: SourceFile, i: number): Chain | undefined {
    const { tokens: t, pair } = f;
    if ((t[i] as Token | undefined)?.type !== 'ident') return undefined;
    const segs: Seg[] = [];
    for (;;) {
      const name = (t[i] as Token).text;
      let j = i + 1;
      if ((t[j] as Token)?.text === '<' && /^[A-Z]/.test(name)) {
        let depth = 0;
        let n = j;
        while (n < t.length && n - j < 40) {
          const x = t[n] as Token;
          if (x.text === '<') depth++;
          else if (x.text === '>') depth--;
          else if (x.type !== 'ident' && x.text !== ',' && x.text !== '?' && x.text !== '.') break;
          if (depth === 0) break;
          n++;
        }
        const after = t[n + 1] as Token | undefined;
        if (depth === 0 && (after?.text === '(' || after?.text === '.')) j = n + 1;
      }
      let args: Seg['args'];
      if ((t[j] as Token)?.text === '(') {
        args = [j + 1, pair[j] as number];
        j = (pair[j] as number) + 1;
      }
      segs.push({ name, start: i, args });
      const dot = t[j] as Token | undefined;
      if ((dot?.text === '.' || dot?.text === '?.') && (t[j + 1] as Token)?.type === 'ident') {
        i = j + 1;
        continue;
      }
      return { segs, end: j };
    }
  }

  private splitArgs(f: SourceFile, [start, end]: [number, number]): Arg[] {
    const { tokens: t, pair } = f;
    const args: Arg[] = [];
    let i = start;
    while (i < end) {
      const from = i;
      while (i < end && (t[i] as Token).text !== ',') {
        const token = (t[i] as Token).text;
        if (token === '<') {
          const close = endOfTypeArguments(f, i, end);
          const next = close === undefined ? '' : (t[close]?.text ?? '');
          let collection = false;
          if (next === '[' || next === '{') {
            // A collection's type arguments begin an operand. Look past operators that can
            // also end one, so `a! < b, c > [d]` splits at the comma.
            let before = i - 1;
            while (t[before]?.text === '!') before--;
            const sign = t[before];
            const firstSign = t[before - 1];
            if (
              (sign?.text === '+' || sign?.text === '-') &&
              firstSign?.text === sign.text &&
              firstSign.end === sign.start
            ) {
              before -= 2;
            }
            const prev = t[before];
            collection =
              before < from ||
              prev?.text === 'const' ||
              prev?.text === 'throw' ||
              (prev?.type === 'punct' && ![')', ']', '}'].includes(prev.text));
          }
          if (
            close !== undefined &&
            (collection || ['(', '.', '==', '!=', ')', ']', '}', ';', ':', ','].includes(next))
          ) {
            i = close;
            continue;
          }
        }
        i = ['(', '[', '{'].includes(token) ? (pair[i] as number) + 1 : i + 1;
      }
      if (i > from) {
        const named = (t[from] as Token).type === 'ident' && (t[from + 1] as Token)?.text === ':';
        args.push(
          named
            ? { name: (t[from] as Token).text, start: from + 2, end: i }
            : { start: from, end: i },
        );
      }
      i++;
    }
    return args;
  }

  /** Evaluates an expression's tokens; `null` when anything in it is out of reach. */
  private evalRange(
    f: SourceFile,
    start: number,
    end: number,
    scope: Member | undefined,
    assignmentValues?: AssignmentValues,
  ): Value {
    const { tokens: t } = f;
    let pos = start;
    const peek = () => (pos < end ? (t[pos] as Token) : undefined);
    const primary = (): Value | undefined => {
      const tok = peek();
      if (!tok) return undefined;
      if (tok.type === 'number') {
        pos++;
        return { k: 'num', v: tok.value as number };
      }
      if (tok.type === 'string') {
        pos++;
        return typeof tok.value === 'string' ? { k: 'str', v: tok.value } : null;
      }
      if (tok.text === '(') {
        const close = f.pair[pos] as number;
        const inner = this.evalRange(f, pos + 1, close, scope, assignmentValues);
        pos = close + 1;
        return inner;
      }
      if (tok.type === 'ident') {
        const chain = this.parseChain(f, pos);
        if (!chain || chain.end > end) return undefined;
        pos = chain.end;
        return this.evalChain(f, chain.segs, scope, assignmentValues);
      }
      return undefined;
    };
    const unary = (): Value | undefined => {
      const tok = peek();
      if (tok && (tok.text === '-' || tok.text === '+')) {
        pos++;
        const v = unary();
        if (v === undefined) return undefined;
        return v?.k === 'num' ? { k: 'num', v: tok.text === '-' ? -v.v : v.v } : null;
      }
      return primary();
    };
    const binary = (ops: string[], next: () => Value | undefined): Value | undefined => {
      let left = next();
      while (left !== undefined && peek() && ops.includes((peek() as Token).text)) {
        const op = (peek() as Token).text;
        pos++;
        const right = next();
        if (right === undefined) return undefined;
        if (left?.k === 'num' && right?.k === 'num') {
          const [a, b] = [left.v, right.v];
          const v =
            op === '+'
              ? a + b
              : op === '-'
                ? a - b
                : op === '*'
                  ? a * b
                  : op === '/'
                    ? a / b
                    : op === '%'
                      ? a % b
                      : Math.trunc(a / b);
          left = Number.isFinite(v) ? { k: 'num', v } : null;
        } else left = null;
      }
      return left;
    };
    const mul = () => binary(['*', '/', '~/', '%'], unary);
    const add = () => binary(['+', '-'], mul);
    const value = add();
    return value === undefined || pos !== end ? null : value;
  }

  private evalChain(
    f: SourceFile,
    segs: Seg[],
    scope: Member | undefined,
    assignmentValues?: AssignmentValues,
  ): Value {
    const last = segs[segs.length - 1] as Seg;
    const names = segs.map((s) => s.name);
    const callInside = segs.slice(0, -1).some((s) => s.args);
    if (last.args) {
      const args = this.splitArgs(f, last.args);
      const num = (a: Arg | undefined): number | undefined => {
        if (!a) return undefined;
        const v = this.evalRange(f, a.start, a.end, scope, assignmentValues);
        return v?.k === 'num' ? v.v : undefined;
      };
      if (segs.length > 1 && (last.name === 'withValues' || last.name === 'withOpacity')) {
        const receiver = this.evalChain(f, segs.slice(0, -1), scope, assignmentValues);
        if (receiver?.k !== 'color') return null;
        const x = num(last.name === 'withOpacity' ? args[0] : args.find((a) => a.name === 'alpha'));
        if (x === undefined) return null;
        // `withOpacity` rounds the alpha to 8 bits; `withValues` keeps it as written.
        const a =
          last.name === 'withOpacity' ? opacityToAlpha(x) : Math.min(255, Math.max(0, x * 255));
        return { k: 'color', c: { ...receiver.c, a } };
      }
      if (callInside) return null;
      const channel = (n: number | undefined) =>
        n === undefined ? undefined : Math.trunc(n) & 255;
      switch (names.join('.')) {
        case 'Color': {
          const v = num(args[0]);
          return args.length === 1 && v !== undefined ? { k: 'color', c: fromArgb32(v) } : null;
        }
        case 'Color.fromARGB': {
          const [a, r, g, b] = args.map((x) => channel(num(x)));
          return [a, r, g, b].some((x) => x === undefined) || args.length !== 4
            ? null
            : { k: 'color', c: { a: a as number, r: r as number, g: g as number, b: b as number } };
        }
        case 'Color.fromRGBO': {
          const [r, g, b] = args.slice(0, 3).map((x) => channel(num(x)));
          const o = num(args[3]);
          return [r, g, b, o].some((x) => x === undefined) || args.length !== 4
            ? null
            : {
                k: 'color',
                c: {
                  r: r as number,
                  g: g as number,
                  b: b as number,
                  a: opacityToAlpha(o as number),
                },
              };
        }
        case 'Color.alphaBlend': {
          const [fg, bg] = args
            .slice(0, 2)
            .map((x) => this.evalRange(f, x.start, x.end, scope, assignmentValues));
          return args.length === 2 && fg?.k === 'color' && bg?.k === 'color'
            ? { k: 'color', c: alphaBlend(fg.c, bg.c) }
            : null;
        }
        default:
          return null;
      }
    }
    if (callInside) return null;
    if (names[0] === 'Colors' && names.length === 2) {
      if (names[1] === 'white') return { k: 'color', c: { r: 255, g: 255, b: 255, a: 255 } };
      if (names[1] === 'black') return { k: 'color', c: { r: 0, g: 0, b: 0, a: 255 } };
      if (names[1] === 'transparent') return { k: 'color', c: { r: 0, g: 0, b: 0, a: 0 } };
      return null;
    }
    if (names[0] === 'FontWeight' && names.length === 2) {
      const w = WEIGHTS[names[1] as string];
      return w === undefined ? null : { k: 'num', v: w };
    }
    return this.lookup(f, names, scope, (segs[0] as Seg).start, assignmentValues);
  }

  /** Whether an expression is one of the color forms the scanner lists. */
  private isColorChain(segs: Seg[]): boolean {
    const last = segs[segs.length - 1] as Seg;
    if (
      last.args &&
      segs.length > 1 &&
      (last.name === 'withValues' || last.name === 'withOpacity')
    ) {
      return true;
    }
    if (segs.length === 1) return segs[0]?.name === 'Color' && segs[0].args !== undefined;
    if (segs.length === 2 && segs[0]?.name === 'Color') {
      return last.args !== undefined && ['fromARGB', 'fromRGBO', 'alphaBlend'].includes(last.name);
    }
    return segs.length === 2 && segs[0]?.name === 'Colors' && last.args === undefined;
  }

  // ---------------------------------------------------------------- items

  private text(f: SourceFile, start: number, end: number): string {
    if (end <= start) return '';
    const from = (f.tokens[start] as Token).start;
    const to = (f.tokens[end - 1] as Token).end;
    return f.src
      .slice(from, to)
      .replace(/\s+/g, ' ')
      .replace(/([([{]) /g, '$1')
      .replace(/,? ([)\]}])/g, '$1');
  }

  private scanFile(f: SourceFile, out: ItemCollector): void {
    const at = (i: number) => `${f.path}:${(f.tokens[i] as Token).line}`;
    const skip = new Uint8Array(f.tokens.length);
    const markSkip = (s: number, e: number) => skip.fill(1, s, e);
    // Declarations: constants, then components.
    for (const m of f.members) {
      if (m.kind !== 'field' || !m.init) continue;
      const constant = m.mods.includes('const') || m.mods.includes('final');
      if (!constant || (m.className !== undefined && !m.mods.includes('static'))) continue;
      const [s, e] = m.init;
      const name = m.className ? `${m.className}.${m.name}` : m.name;
      const chain = this.parseChain(f, s);
      const isColor = chain !== undefined && chain.end === e && this.isColorChain(chain.segs);
      const entry = this.consts.get(name)?.find((x) => x.member === m);
      if (!entry) continue;
      const v = this.resolveConst(entry);
      const raw = this.text(f, s, e);
      if (v?.k === 'color' || isColor) {
        out.add({ kind: 'color', raw, value: v?.k === 'color' ? toHex(v.c) : null, name }, at(s));
        markSkip(s, e);
      } else if (v === null && chain?.end === e && chain.segs.every((seg) => !seg.args)) {
        const args = this.fontArgs(f, chain.segs, m, 0);
        if (args.length > 0) this.textStyle(f, chain, s, args, out, name);
      } else if (
        m.className !== undefined &&
        m.mods.includes('static') &&
        m.mods.includes('const') &&
        !m.name.startsWith('_')
      ) {
        if (v?.k === 'num') {
          out.add({ kind: 'length', raw, value: v.v, unit: 'px', name }, at(s));
        } else if (v?.k === 'str' && FAMILY_NAME.test(name)) {
          out.add({ kind: 'text-style', raw, value: null, fontFamily: v.v, name }, at(s));
        }
      }
    }
    for (const cls of f.classes) {
      if (!cls.superName || !WIDGETS.has(cls.superName)) continue;
      const ctor =
        cls.members.find((m) => m.qname === cls.name && m.params) ??
        cls.members.find((m) => m.qname.startsWith(`${cls.name}.`) && m.params);
      const params = ctor ? this.paramNames(f, ctor.params as [number, number]) : [];
      out.add(
        {
          kind: 'component',
          raw: `class ${cls.name} extends ${cls.superName}`,
          value: null,
          name: cls.name,
          params,
        },
        `${f.path}:${cls.line}`,
      );
    }
    // Uses: a linear scan, in source order.
    const t = f.tokens;
    for (let i = 0; i < t.length; i++) {
      if (skip[i]) continue;
      const tok = t[i] as Token;
      if (tok.type !== 'ident') continue;
      const prev = t[i - 1];
      if (prev && (prev.text === '.' || prev.text === '?.' || prev.text === '..')) continue;
      const chain = this.parseChain(f, i);
      if (!chain) continue;
      const scope = this.memberAt(f, i);
      if (this.isColorChain(chain.segs)) {
        const v = this.evalChain(f, chain.segs, scope);
        out.add(
          {
            kind: 'color',
            raw: this.text(f, i, chain.end),
            value: v?.k === 'color' ? toHex(v.c) : null,
          },
          at(i),
        );
        i = chain.end - 1;
        continue;
      }
      this.useChain(f, chain, i, scope, out, markSkip);
    }
  }

  private useChain(
    f: SourceFile,
    chain: Chain,
    i: number,
    scope: Member | undefined,
    out: ItemCollector,
    markSkip: (s: number, e: number) => void,
  ): void {
    const { segs } = chain;
    const root = segs[0] as Seg;
    const second = segs[1];
    const at = (idx: number) => `${f.path}:${(f.tokens[idx] as Token).line}`;
    const number = (a: Arg): Value => this.evalRange(f, a.start, a.end, scope);
    const length = (a: Arg, kind: 'length' | 'radius') => {
      if (this.text(f, a.start, a.end).startsWith('double.')) return; // infinity: not a value
      const v = number(a);
      out.add(
        {
          kind,
          raw: this.text(f, a.start, a.end),
          value: v?.k === 'num' ? v.v : null,
          unit: 'px',
        },
        at(a.start),
      );
    };
    const themeArgs = segs.length === 1 ? root.args : segs.length === 2 ? second?.args : undefined;
    const themes = themeArgs && this.themeClasses.get(root.name);
    if (themeArgs && themes) {
      const theme =
        themes.find(({ file }) => file === f) ??
        this.importedEntry(f, f.imports, themes) ??
        (themes.length === 1 ? themes[0] : undefined);
      const m = scope;
      let base = m
        ? m.className && !m.qname.startsWith(`${m.className}.`)
          ? `${m.className}.${m.qname}`
          : m.qname
        : root.name;
      // `final light = Tokens(...)` inside a function: the variable tells the instances apart.
      let before = i - 1;
      while (['const', 'new'].includes(f.tokens[before]?.text as string)) before--;
      let after = chain.end;
      while (f.tokens[before]?.text === '(' && f.pair[before] === after) {
        before--;
        after++;
      }
      if (
        m?.kind === 'func' &&
        f.tokens[before]?.text === '=' &&
        f.tokens[before - 1]?.type === 'ident'
      ) {
        base = `${base}.${(f.tokens[before - 1] as Token).text}`;
      }
      for (const arg of this.splitArgs(f, themeArgs)) {
        if (!arg.name) continue;
        const exprChain = this.parseChain(f, arg.start);
        const isColor =
          exprChain !== undefined && exprChain.end === arg.end && this.isColorChain(exprChain.segs);
        const v = this.evalRange(f, arg.start, arg.end, scope);
        const unresolvedColor = v === null && theme?.colorFields.has(arg.name);
        if (v?.k !== 'color' && !isColor && !unresolvedColor) continue;
        out.add(
          {
            kind: 'color',
            raw: this.text(f, arg.start, arg.end),
            value: v?.k === 'color' ? toHex(v.c) : null,
            name: `${base}.${arg.name}`,
          },
          at(arg.start),
        );
        markSkip(arg.start, arg.end);
      }
      return;
    }
    if (root.name === 'EdgeInsets' || root.name === 'EdgeInsetsDirectional') {
      if (second?.args && !second.name.startsWith('_')) {
        const args = this.splitArgs(f, second.args);
        if (['all', 'symmetric', 'only', 'fromLTRB'].includes(second.name)) {
          for (const arg of args) length(arg, 'length');
        }
      }
      return;
    }
    if (root.name === 'SizedBox' && root.args && segs.length === 1) {
      for (const arg of this.splitArgs(f, root.args)) {
        if (arg.name === 'width' || arg.name === 'height') length(arg, 'length');
      }
      return;
    }
    if (
      (root.name === 'Radius' || root.name === 'BorderRadius') &&
      second?.name === 'circular' &&
      second.args
    ) {
      const [arg] = this.splitArgs(f, second.args);
      if (arg) length(arg, 'radius');
      return;
    }
    // Bare style references are followed in declarations and copyWith receivers only.
    if (segs.every((seg) => !seg.args)) return;
    const fontArgs = this.fontArgs(f, segs, scope, 0);
    if (fontArgs.length > 0) this.textStyle(f, chain, i, fontArgs, out);
  }

  /**
   * The font properties of a style, its aliases, then each `copyWith` in order.
   * A later call overrides; `null` keeps the earlier property.
   */
  private fontArgs(
    f: SourceFile,
    segs: Seg[],
    scope: Member | undefined,
    depth: number,
  ): FontArg[] {
    const out: FontArg[] = [];
    // A bare name can be the whole initializer or the receiver before `.copyWith(`.
    const k = segs.findIndex((s, idx) => idx > 0 && s.name === 'copyWith' && s.args);
    const receiver = k > 0 ? segs.slice(0, k) : segs;
    if (
      depth < 4 &&
      receiver.length > 0 &&
      receiver.length <= 2 &&
      receiver.every((s) => !s.args)
    ) {
      const init = this.findInit(
        f,
        receiver.map((s) => s.name),
        scope,
      );
      if (init) {
        const [start, end] = init.range;
        const prefix = init.f.tokens[start]?.text;
        const chain = this.parseChain(
          init.f,
          prefix === 'const' || prefix === 'new' ? start + 1 : start,
        );
        if (chain?.end === end)
          out.push(...this.fontArgs(init.f, chain.segs, init.scope, depth + 1));
      }
    }
    segs.forEach((seg, idx) => {
      if (!seg.args || !(seg.name === 'TextStyle' || (idx > 0 && seg.name === 'copyWith'))) return;
      for (const arg of this.splitArgs(f, seg.args)) {
        if (!arg.name || !FONT_KEYS.includes(arg.name)) continue;
        let { start, end } = arg;
        if (seg.name === 'copyWith') {
          // Strip grouping from the whole argument to recognize a literal null.
          while (f.tokens[start]?.text === '(' && f.pair[start] === end - 1) {
            start++;
            end--;
          }
        }
        if (end === start + 1 && f.tokens[start]?.text === 'null') continue;
        out.push({ ...arg, f, scope });
      }
    });
    return out;
  }

  /** The initializer a name stands for: a local of the function, or a constant. */
  private findInit(
    f: SourceFile,
    names: string[],
    scope: Member | undefined,
  ): { f: SourceFile; range: [number, number]; scope: Member | undefined } | undefined {
    const name = names[0] as string;
    if (names.length === 2) {
      // A parameter can hide the class in a qualified receiver.
      if (scope?.shadow.has(name)) return undefined;
      const entry = this.constEntry(f, names.join('.'));
      const range = entry?.member.init;
      return entry && range ? { f: entry.file, range, scope: entry.member } : undefined;
    }
    if (names.length !== 1) return undefined;
    const local = scope?.locals.get(name);
    if (local) return { f, range: local, scope };
    if (scope?.shadow.has(name)) return undefined;
    const entry =
      (scope?.className && this.constEntry(f, `${scope.className}.${name}`)) ||
      this.constEntry(f, name);
    const range = entry?.member.init;
    return entry && range ? { f: entry.file, range, scope: entry.member } : undefined;
  }

  private textStyle(
    f: SourceFile,
    chain: Chain,
    i: number,
    args: FontArg[],
    out: ItemCollector,
    name?: string,
  ): void {
    const draft: ItemDraft = { kind: 'text-style', raw: this.text(f, i, chain.end), value: null };
    if (name) draft.name = name;
    const unresolved: Record<string, string> = {};
    // A later `copyWith` overrides an earlier property.
    const last = new Map<string, FontArg>();
    for (const arg of args) last.set(arg.name as string, arg);
    for (const arg of last.values()) {
      const v = this.evalRange(arg.f, arg.start, arg.end, arg.scope);
      const raw = this.text(arg.f, arg.start, arg.end);
      if (arg.name === 'fontFamily') {
        if (v?.k === 'str') draft.fontFamily = v.v;
        else unresolved.fontFamily = raw;
      } else if (v?.k === 'num') {
        if (arg.name === 'fontSize') draft.value = v.v;
        else if (arg.name === 'fontWeight') draft.fontWeight = v.v;
        else if (arg.name === 'height') draft.height = v.v;
        else draft.letterSpacing = v.v;
      } else unresolved[arg.name as string] = raw;
    }
    if (draft.value !== null) draft.unit = 'px';
    if (Object.keys(unresolved).length > 0) draft.unresolved = unresolved;
    out.add(draft, `${f.path}:${(f.tokens[i] as Token).line}`);
  }

  /** A constructor's parameter names, `key` left out. */
  private paramNames(f: SourceFile, [start, end]: [number, number], withKey = false): string[] {
    const { tokens: t, pair } = f;
    const names: string[] = [];
    let i = start;
    let groupEnd = -1;
    let chunk: number[] = [];
    const flush = () => {
      const eq = chunk.findIndex((x) => (t[x] as Token).text === '=');
      const part = eq < 0 ? chunk : chunk.slice(0, eq);
      let name: string | undefined;
      for (let n = 0; n < part.length; n++) {
        const tok = t[part[n] as number] as Token;
        if (
          (tok.text === 'this' || tok.text === 'super') &&
          (t[(part[n] as number) + 1] as Token)?.text === '.'
        ) {
          name = (t[(part[n] as number) + 2] as Token).text;
          break;
        }
      }
      if (name === undefined) {
        for (const x of part) {
          const tok = t[x] as Token;
          if (tok.type === 'ident' && tok.text !== 'required') name = tok.text;
        }
      }
      if (name && (withKey || name !== 'key')) names.push(name);
      chunk = [];
    };
    while (i < end) {
      const tok = t[i] as Token;
      const prev = t[i - 1] as Token | undefined;
      if ((tok.text === '{' || tok.text === '[') && (i === start || prev?.text === ',')) {
        groupEnd = pair[i] as number;
        i++;
        continue;
      }
      if (i === groupEnd) {
        i++;
        continue;
      }
      if (tok.text === ',') {
        flush();
        i++;
        continue;
      }
      if (tok.text === '<') {
        const close = endOfTypeArguments(f, i, end);
        if (close !== undefined) {
          i = close;
          continue;
        }
      }
      if (['(', '[', '{'].includes(tok.text)) {
        // A nested bracket: its content is not a parameter name; keep the opener's neighbors only.
        i = (pair[i] as number) + 1;
        continue;
      }
      chunk.push(i);
      i++;
    }
    flush();
    return names;
  }
}

/** A theme constructor can take non-colors too. Keep unknown values only for known color fields. */
function colorFieldNames(f: SourceFile, member: Member): string[] {
  if (member.kind !== 'field' || member.mods.includes('static')) return [];
  const { tokens } = f;
  const last = (member.init?.[0] ?? member.end) - 2;
  let first = last;
  // The structure reader records the name before `=` or `;`. Walk back over grouped declarations.
  while (
    first - 2 >= member.start &&
    tokens[first - 1]?.text === ',' &&
    tokens[first - 2]?.type === 'ident'
  ) {
    first -= 2;
  }
  const typeAt = tokens[first - 1]?.text === '?' ? first - 2 : first - 1;
  if (typeAt < member.start || tokens[typeAt]?.text !== 'Color') return [];
  const names: string[] = [];
  for (let i = first; i <= last; i += 2) names.push((tokens[i] as Token).text);
  return names;
}

/** Skips a balanced type argument list. A comparison in a default can also start with `<`. */
function endOfTypeArguments(f: SourceFile, start: number, end: number): number | undefined {
  const { tokens, pair } = f;
  let depth = 1;
  for (let i = start + 1; i < end; i++) {
    const tok = tokens[i] as Token;
    if (tok.text === '<') depth++;
    else if (tok.text === '>') {
      if (--depth === 0) return i + 1;
    } else if (tok.text === '(') i = pair[i] as number;
    else if (tok.type !== 'ident' && tok.text !== ',' && tok.text !== '?' && tok.text !== '.')
      break;
  }
  return undefined;
}

function pairBrackets(tokens: Token[]): Int32Array {
  const pair = new Int32Array(tokens.length).fill(-1);
  const stack: number[] = [];
  tokens.forEach((tok, i) => {
    if (tok.type !== 'punct') return;
    if (tok.text === '(' || tok.text === '[' || tok.text === '{') stack.push(i);
    else if (tok.text === ')' || tok.text === ']' || tok.text === '}') {
      const open = stack.pop() as number;
      pair[open] = i;
    }
  });
  return pair;
}

/** Finds local initializers and names that need to be resolved at the point of use. */
function collectLocals(f: SourceFile, member: Member, start: number, end: number): void {
  const { tokens: t, pair } = f;
  for (let i = start; i < end; i++) {
    const tok = t[i] as Token;
    if (tok.text !== '=' || (t[i - 1] as Token | undefined)?.type !== 'ident') continue;
    const before = t[i - 2] as Token | undefined;
    const name = (t[i - 1] as Token).text;
    if (t[start - 1]?.text === '{' && ['{', '}', ';', ')', 'else'].includes(before?.text ?? '')) {
      member.body ??= { start, reassigned: new Set() };
      member.body.reassigned.add(name);
    }
    if (!before || !(before.type === 'ident' || before.text === '>' || before.text === '?'))
      continue;
    // `const` and `final` only: another local can be assigned again, and then names no one value.
    let k = i - 2;
    let immutable = false;
    while (k >= start && !['{', '}', ';', '(', ',', '=>'].includes((t[k] as Token).text)) {
      if ((t[k] as Token).text === 'const' || (t[k] as Token).text === 'final') immutable = true;
      k--;
    }
    if (!immutable) {
      member.shadow.add(name);
      continue;
    }
    let j = i + 1;
    while (j < end && (t[j] as Token).text !== ';' && (t[j] as Token).text !== ',') {
      j = ['(', '[', '{'].includes((t[j] as Token).text) ? (pair[j] as number) + 1 : j + 1;
    }
    if (!member.locals.has(name)) member.locals.set(name, [i + 1, j]);
  }
}

type Binding = { declaration: number; writes: Range[] } | undefined;

/** Reaching assignments for one name. An empty set means a path has an unknown value. */
function localWritesAt(
  f: SourceFile,
  start: number,
  end: number,
  name: string,
  at: number,
): Range[] | undefined {
  const { tokens: t, pair } = f;
  if (at < start || at >= end) return undefined;
  const text = (i: number) => t[i]?.text;
  const closeAt = (i: number) => pair[i] ?? -1;
  let unsupported = false;

  // An opaque expression might write the name via an assignment, increment or pattern.
  const checkOpaque = (from: number, to: number, compound = false) => {
    let mentionsName = false;
    let writes = false;
    for (let i = from; i < to; i++) {
      const { text: token, type, value } = t[i] as Token;
      if (type === 'string' && value === null && token.includes(name)) unsupported = true;
      if (i < at && at < to && (token === '=>' || (token === '{' && at < closeAt(i)))) {
        unsupported = true;
      }
      mentionsName ||= token === name;
      writes ||=
        (token.endsWith('=') && !['==', '!=', '<=', '>='].includes(token)) ||
        ((token === '+' || token === '-') && token === text(i + 1)) ||
        (['<', '>'].includes(token) && text(i + 1) === `${token}=`);
    }
    unsupported ||= mentionsName && (writes || compound);
  };

  const block = (from: number, to: number, incoming: Binding, depth: number): Binding => {
    let binding = incoming;
    for (let i = from; i < to && i < at && !unsupported; ) {
      [i, binding] = statement(i, to, binding, depth);
    }
    return binding;
  };

  const statement = (
    i: number,
    limit: number,
    incoming: Binding,
    depth: number,
  ): [number, Binding] => {
    if (depth > 64 || i >= limit) {
      unsupported = true;
      return [limit, incoming];
    }
    if (text(i) === '{') {
      const close = closeAt(i);
      const inner = block(i + 1, close, incoming, depth + 1);
      // Leaving a block restores the outer binding if the block declared the same name.
      return [
        close + 1,
        at < close || inner?.declaration === incoming?.declaration ? inner : incoming,
      ];
    }
    if (text(i) === 'if' && text(i + 1) === '(') {
      const close = closeAt(i + 1);
      checkOpaque(i + 2, close);
      unsupported ||= t.slice(i + 2, close).some((token) => token.text === 'case');
      if (at <= close || unsupported) return [close + 1, incoming];
      const [afterThen, then] = statement(close + 1, limit, incoming, depth + 1);
      if (at < afterThen) return [afterThen, then];
      const [afterElse, otherwise] =
        text(afterThen) === 'else' && at > afterThen
          ? statement(afterThen + 1, limit, incoming, depth + 1)
          : [afterThen, incoming];
      if (at < afterElse) return [afterElse, otherwise];
      if (!incoming) return [afterElse, incoming];
      const left = then?.declaration === incoming.declaration ? then.writes : incoming.writes;
      const right =
        otherwise?.declaration === incoming.declaration ? otherwise.writes : incoming.writes;
      const writes = left.length && right.length ? [...new Set([...left, ...right])] : [];
      return [afterElse, { ...incoming, writes }];
    }

    let equal = i;
    while (equal < limit && !['=', ';'].includes(text(equal) as string) && closeAt(equal) < 0)
      equal++;
    const lhs = equal - 1;
    const hasRhs = text(equal) === '=';
    // A qualified type can precede a declaration, but a dotted receiver isn't a local write.
    const prefix = t.slice(i, lhs);
    const declaration =
      (hasRhs || text(equal) === ';') &&
      lhs > i &&
      t[lhs]?.type === 'ident' &&
      text(lhs - 1) !== '.' &&
      prefix.every(
        (token) => token.type === 'ident' || ['?', '.', '<', '>', ','].includes(token.text),
      ) &&
      !['return', 'throw', 'yield', 'await'].includes(text(i) as string);
    const assignment = hasRhs && lhs === i && t[lhs]?.type === 'ident';

    // Track shadowing from a declaration list even when we can't read its individual initializers.
    const typeEnd = prefix.findLastIndex((token) => token.text === '>');
    let sibling = declaration
      ? prefix.findIndex(
          (token, j) => j > typeEnd && token.text === name && prefix[j + 1]?.text === ',',
        )
      : -1;
    if (sibling >= 0) sibling += i;
    let semi = equal;
    let compound =
      ['for', 'while', 'do', 'switch', 'try'].includes(text(i) as string) || text(i + 1) === ':';
    while (semi < limit && text(semi) !== ';') {
      const close = closeAt(semi);
      compound ||= text(semi) === '{';
      if (declaration && text(semi) === ',' && text(semi + 1) === name) sibling = semi + 1;
      semi = close >= 0 ? close + 1 : semi + 1;
    }
    const simpleWrite = declaration || assignment;
    checkOpaque(simpleWrite && hasRhs ? equal + 1 : i, semi, compound && !simpleWrite);
    if (at <= semi) return [semi + 1, incoming];
    if (sibling >= 0) return [semi + 1, { declaration: sibling, writes: [] }];
    if (text(lhs) !== name) return [semi + 1, incoming];
    // A late initializer runs on first read and can observe values written after its declaration.
    const writes: Range[] =
      hasRhs && !prefix.some((token) => token.text === 'late') ? [[equal + 1, semi]] : [];
    if (declaration) return [semi + 1, { declaration: lhs, writes }];
    if (assignment && incoming) return [semi + 1, { ...incoming, writes }];
    return [semi + 1, incoming];
  };

  const result = block(start, end, undefined, 0);
  return unsupported ? [] : result?.writes;
}

function sameValue(a: Exclude<Value, null>, b: Exclude<Value, null>): boolean {
  if (a.k === 'color' && b.k === 'color') {
    return a.c.r === b.c.r && a.c.g === b.c.g && a.c.b === b.c.b && a.c.a === b.c.a;
  }
  return a.k !== 'color' && b.k !== 'color' && a.k === b.k && a.v === b.v;
}

/** The URIs a file imports or exports, and the prefixes it gives them. */
function readImports(f: SourceFile): void {
  const t = f.tokens;
  for (let i = 0; i < t.length - 1; i++) {
    const tok = t[i] as Token;
    if ((tok.text !== 'import' && tok.text !== 'export') || t[i + 1]?.type !== 'string') continue;
    if (i > 0 && (t[i - 1] as Token).text !== ';') continue;
    const uri = (t[i + 1] as Token).value;
    if (typeof uri !== 'string') continue;
    f.imports.push(uri);
    if (tok.text === 'export') {
      f.exports.push(uri);
      continue;
    }
    for (let j = i + 2; j < t.length && (t[j] as Token).text !== ';'; j++) {
      if ((t[j] as Token).text === 'as' && t[j + 1]?.type === 'ident') {
        const prefix = (t[j + 1] as Token).text;
        f.prefixes.set(prefix, [...(f.prefixes.get(prefix) ?? []), uri]);
      }
    }
  }
}

/** Whether `uri`, written in the file at `from`, names the file at `target` (both `/`-separated). */
function importMatches(from: string, uri: string, target: string): boolean {
  if (uri.startsWith('dart:')) return false;
  if (uri.startsWith('package:')) {
    const rest = uri.replace(/^package:[^/]+\//, '');
    return target === rest || target.endsWith(`/lib/${rest}`) || target.endsWith(`/${rest}`);
  }
  const parts = from.split('/').slice(0, -1);
  for (const part of uri.split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '.' && part !== '') parts.push(part);
  }
  return parts.join('/') === target;
}
