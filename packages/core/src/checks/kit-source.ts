import ts from 'typescript5';
import { type Finding, finding, pointerOf } from '../finding.js';
import type { Model } from '../model.js';
import { cssVarPaths } from '../tokens.js';

const KIT_WEB = 'design/kit/web/';
const STATUS_COMPONENTS = ['Status', 'Banner', 'Toast'];

// ---- TSX ----------------------------------------------------------------------------------------

function normalize(path: string): string {
  const out: string[] = [];
  for (const part of path.split('/')) {
    if (part === '..') out.pop();
    else if (part !== '.' && part !== '') out.push(part);
  }
  return out.join('/');
}

/** Why an import is not allowed (FND §2.5), or undefined. */
function importProblem(model: Model, from: string, spec: string): string | undefined {
  if (spec === 'react') return undefined;
  if (!spec.startsWith('.'))
    return `imports "${spec}"; kit code imports react and design/kit/web/ only`;
  const target = normalize(`${from.slice(0, from.lastIndexOf('/'))}/${spec}`);
  if (!target.startsWith(KIT_WEB)) return `imports "${spec}", outside design/kit/web/`;
  const stem = target.replace(/\.(js|jsx)$/, '');
  const candidates = [
    target,
    `${stem}.tsx`,
    `${stem}.ts`,
    `${target}.tsx`,
    `${target}.ts`,
    `${target}.css`,
    `${target}/index.tsx`,
  ];
  if (!candidates.some((c) => c in model.files)) return `imports "${spec}", which does not exist`;
  return undefined;
}

/** The module specifiers a kit source file names: imports, re-exports, `import()` and `require()`. */
export function moduleSpecifiers(file: string, text: string): string[] {
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      out.push(node.moduleSpecifier.text);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      out.push(node.moduleReference.expression.text);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const arg = node.arguments[0];
      if (
        (callee.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(callee) && callee.text === 'require')) &&
        arg &&
        ts.isStringLiteralLike(arg)
      ) {
        out.push(arg.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

export function tsxFindings(model: Model, file: string, text: string): Finding[] {
  const out: Finding[] = [];
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const at = (node: ts.Node) => ({
    line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
  });
  const add = (check: string, node: ts.Node, message: string) =>
    out.push(finding(check, file, message, at(node)));
  const checkImport = (node: ts.Node, spec: string) => {
    const problem = importProblem(model, file, spec);
    if (problem) add('kit-import', node, problem);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      checkImport(node, node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      checkImport(node, node.moduleSpecifier.text);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      checkImport(node, node.moduleReference.expression.text);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const arg = node.arguments[0];
      if (
        callee.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(callee) && callee.text === 'require')
      ) {
        if (arg && ts.isStringLiteralLike(arg)) checkImport(node, arg.text);
        else add('kit-import', node, 'a dynamic import names a literal path');
      }
      const name = ts.isIdentifier(callee)
        ? callee.text
        : ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : '';
      if (name === 'lazy') add('kit-suspense', node, 'lazy: a kit component renders synchronously');
      if (name === 'use') add('kit-suspense', node, 'use(): a kit component renders synchronously');
    } else if (ts.isIdentifier(node) && node.text === 'Suspense') {
      add('kit-suspense', node, 'Suspense: a kit component renders synchronously');
    } else if (
      ts.isJsxAttribute(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'style'
    ) {
      add(
        'kit-inline-style',
        node,
        'a JSX style attribute: kit code styles through its stylesheet',
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

// ---- CSS ----------------------------------------------------------------------------------------

export interface CssDecl {
  prop: string;
  value: string;
  line: number;
  selector: string;
}
export interface CssAtRule {
  name: string;
  line: number;
}

/** A small tokenizer: declarations with their selector and line, and the at-rules. */
export function parseCss(text: string): { decls: CssDecl[]; atRules: CssAtRule[] } {
  const decls: CssDecl[] = [];
  const atRules: CssAtRule[] = [];
  const stack: string[] = [];
  let buf = '';
  let bufLine = 0;
  let line = 1;
  let paren = 0;
  let quote = '';
  const flush = () => {
    const t = buf.trim();
    buf = '';
    if (t === '' || stack.length === 0) return;
    const i = t.indexOf(':');
    if (i <= 0) return;
    decls.push({
      prop: t.slice(0, i).trim().toLowerCase(),
      value: t
        .slice(i + 1)
        .replace(/!important\s*$/i, '')
        .trim(),
      line: bufLine,
      selector: stack.join(' '),
    });
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (c === '\n') line++;
    if (quote) {
      buf += c;
      if (c === quote && text[i - 1] !== '\\') quote = '';
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end < 0 ? text.length : end + 2;
      for (const ch of text.slice(i, stop)) if (ch === '\n') line++;
      i = stop - 1;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      if (buf.trim() === '') bufLine = line;
      buf += c;
      continue;
    }
    if (c === '(') paren++;
    if (c === ')') paren = Math.max(0, paren - 1);
    if (paren === 0 && c === '{') {
      const prelude = buf.trim();
      if (prelude.startsWith('@'))
        atRules.push({ name: /^@[\w-]+/.exec(prelude)?.[0] ?? prelude, line: bufLine });
      stack.push(prelude);
      buf = '';
    } else if (paren === 0 && c === '}') {
      flush();
      stack.pop();
    } else if (paren === 0 && c === ';') {
      if (buf.trim().startsWith('@'))
        atRules.push({ name: /^@[\w-]+/.exec(buf.trim())?.[0] ?? '', line: bufLine });
      flush();
    } else {
      if (buf.trim() === '' && !/\s/.test(c)) bufLine = line;
      buf += c;
    }
  }
  return { decls, atRules };
}

const NAMED_COLORS = new Set(
  (
    'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown ' +
    'burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan ' +
    'darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid ' +
    'darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet ' +
    'deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ' +
    'ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki ' +
    'lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow ' +
    'lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray ' +
    'lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine ' +
    'mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise ' +
    'mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab ' +
    'orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru ' +
    'pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown ' +
    'seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan ' +
    'teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen'
  ).split(' '),
);
const COLOR_FUNCTIONS = new Set([
  'rgb',
  'rgba',
  'hsl',
  'hsla',
  'hwb',
  'lab',
  'lch',
  'oklab',
  'oklch',
  'color',
  'color-mix',
]);

/** What in a CSS value is not allowed in kit code (FND §2.5), as messages. */
export function literalProblems(prop: string, value: string): string[] {
  const problems: string[] = [];
  const walk = (s: string) => {
    const re =
      /\s+|"[^"]*"|'[^']*'|#[0-9a-fA-F]+|[-+]?(?:\d*\.\d+|\d+)(?:[a-zA-Z]+|%)?|[a-zA-Z_-][\w-]*\(|[a-zA-Z_][\w-]*|--[\w-]+|[(),/*+-]/y;
    let pos = 0;
    while (pos < s.length) {
      re.lastIndex = pos;
      const m = re.exec(s);
      if (!m) {
        pos++;
        continue;
      }
      pos = re.lastIndex;
      const tok = m[0];
      if (/^\s+$/.test(tok) || /^["']/.test(tok)) continue;
      if (tok.startsWith('#')) {
        problems.push(`literal color ${tok}`);
      } else if (tok.endsWith('(')) {
        let depth = 1;
        let end = pos;
        while (end < s.length && depth > 0) {
          if (s[end] === '(') depth++;
          if (s[end] === ')') depth--;
          end++;
        }
        const inner = s.slice(pos, end - 1);
        pos = end;
        const fn = tok.slice(0, -1).toLowerCase();
        if (fn === 'var') {
          if (!/^\s*--[\w-]+\s*$/.test(inner)) problems.push('var() with a fallback');
        } else if (fn === 'url') {
          // A reference, not a literal value.
        } else if (COLOR_FUNCTIONS.has(fn)) problems.push(`literal color ${fn}()`);
        else walk(inner);
      } else if (/^[-+]?(\d|\.)/.test(tok)) {
        const unit = /[a-zA-Z%]+$/.exec(tok)?.[0] ?? '';
        if (unit !== '' && unit !== '%' && unit !== 'fr') problems.push(`literal ${tok}`);
      } else if (NAMED_COLORS.has(tok.toLowerCase())) {
        problems.push(`literal color ${tok}`);
      }
    }
  };
  if (prop === 'z-index') {
    if (!/^(auto|inherit|initial|unset|revert|var\(\s*--[\w-]+\s*\))$/i.test(value)) {
      problems.push(`literal z-index ${value}`);
    }
    return problems;
  }
  walk(value);
  return problems;
}

/** Every alternative of the selector names a destructive variant, outside any :not(). */
function isDestructiveSelector(selector: string): boolean {
  const positive = selector.replace(/:not\([^)]*\)/gi, '');
  const variantSelector = (alt: string) => {
    let variant = false;
    // Attribute selectors first: a quoted value never counts as a class or a nested attribute.
    const rest = alt.replace(
      /\[\s*([\w-]+)\s*(?:([~|^$*]?=)\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\]\s]*)\s*[is]?)?\s*\]/gi,
      (_m, name: string, op?: string, value?: string) => {
        const bare = (value ?? '').replace(/^["']|["']$/g, '').toLowerCase();
        if (
          /^(?:data-studio-variant|data-variant|variant)$/i.test(name) &&
          (op === '=' || op === '~=') &&
          bare === 'destructive'
        )
          variant = true;
        return '';
      },
    );
    return variant || /\.[\w-]*destructive(?![\w-])/i.test(rest);
  };
  // Split on commas outside brackets and quotes.
  const alts: string[] = [];
  let cur = '';
  let depth = 0;
  let quote = '';
  for (let i = 0; i < positive.length; i++) {
    const ch = positive.charAt(i);
    if (quote) {
      if (ch === '\\') cur += positive.charAt(i++);
      else if (ch === quote) quote = '';
    } else if (ch === '\\') {
      cur += ch + positive.charAt(++i);
      continue;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '[') depth++;
    else if (ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      alts.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  alts.push(cur);
  return alts.every(variantSelector);
}

const STATUS_VAR = /^--color-(?:on-)?(?:danger|warning|success|info)(?:-[a-z0-9-]+)?$/;

export function cssFindings(
  model: Model,
  file: string,
  text: string,
  component: string | undefined,
): Finding[] {
  const out: Finding[] = [];
  const { decls, atRules } = parseCss(text);
  const contract = component ? model.kit[component]?.kit : undefined;
  for (const a of atRules) {
    if (['@media', '@container', '@keyframes'].includes(a.name.toLowerCase())) {
      out.push(
        finding('kit-literal', file, `${a.name}: adaptation lives in adapt, and v1 has no motion`, {
          line: a.line,
        }),
      );
    }
  }
  const defined = new Set(decls.filter((d) => d.prop.startsWith('--')).map((d) => d.prop));
  const used: { name: string; line: number }[] = [];
  for (const d of decls) {
    if (/^(transition|animation)(-|$)/.test(d.prop)) {
      out.push(finding('kit-literal', file, `${d.prop}: v1 has no motion`, { line: d.line }));
      continue;
    }
    for (const problem of literalProblems(d.prop, d.value)) {
      out.push(finding('kit-literal', file, `${d.prop}: ${problem}`, { line: d.line }));
    }
    if (
      d.prop === 'position' &&
      /^(absolute|fixed)$/i.test(d.value) &&
      contract &&
      !contract.layer
    ) {
      out.push(
        finding('kit-position', file, `position: ${d.value} needs a contract with a layer`, {
          line: d.line,
        }),
      );
    }
    for (const m of d.value.matchAll(/var\(\s*(--[\w-]+)/g)) {
      const name = m[1] as string;
      used.push({ name, line: d.line });
      if (
        STATUS_VAR.test(name) &&
        component &&
        !STATUS_COMPONENTS.includes(component) &&
        !isDestructiveSelector(d.selector)
      ) {
        out.push(
          finding(
            'status-role-scope',
            file,
            `${name} is a status role: Status, Banner, Toast and destructive variants only`,
            {
              line: d.line,
            },
          ),
        );
      }
    }
  }
  if (contract && model.tokenEntries.length > 0 && component) {
    const vars = cssVarPaths(model.tokenEntries);
    const paths = new Set<string>();
    for (const u of used) {
      if (defined.has(u.name)) continue;
      const path = vars.get(u.name);
      if (!path) {
        out.push(finding('kit-tokens', file, `${u.name} names no token`, { line: u.line }));
      } else {
        paths.add(path);
        if (!contract.tokens.includes(path)) {
          out.push(
            finding('kit-tokens', file, `${path} is used but not listed in the contract's tokens`, {
              line: u.line,
            }),
          );
        }
      }
    }
    contract.tokens.forEach((path, i) => {
      if (!paths.has(path)) {
        out.push(
          finding(
            'kit-tokens',
            model.kit[component]?.file ?? file,
            `${path} is listed but its stylesheet does not use it`,
            {
              pointer: pointerOf(['tokens', i]),
            },
          ),
        );
      }
    });
  }
  return out;
}
