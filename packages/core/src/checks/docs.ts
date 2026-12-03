import { type Finding, finding } from '../finding.js';
import type { Model } from '../model.js';
import { pascalName, provenanceSchema, RE } from '../schema/common.js';

// ---- design-md (FND §2.2) -----------------------------------------------------------------------

const BULLET = /^- \*\*D(\d+)\*\* \((\d{4}-\d{2}-\d{2})\)( \(proposed\))? (.+)$/;
const STRUCK = /^- ~~\*\*D(\d+)\*\* \((\d{4}-\d{2}-\d{2})\)( \(proposed\))? (.+)~~$/;
const TAG_RULES: Record<string, RegExp> = {
  page: RE.kebab,
  state: RE.stateId,
  component: RE.pascal,
  entity: RE.kebab,
  token: RE.tokenPath,
};

function validDate(s: string): boolean {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** Strips the trailing `(replaces D<k>)` and `[kind:value]` groups of a decision. */
function trailing(rule: string): { rule: string; replaces?: number; badTag?: string } {
  let rest = rule.trimEnd();
  let replaces: number | undefined;
  let badTag: string | undefined;
  for (;;) {
    const tag = /\s\[([a-z]+):([^\]\s]*)\]$/.exec(rest);
    if (tag) {
      const re = TAG_RULES[tag[1] as string];
      if (!re) break;
      if (!re.test(tag[2] as string)) badTag = tag[0].trim();
      rest = rest.slice(0, tag.index).trimEnd();
      continue;
    }
    const rep = /\s\(replaces D(\d+)\)$/.exec(rest);
    if (rep) {
      replaces = Number(rep[1]);
      rest = rest.slice(0, rep.index).trimEnd();
      continue;
    }
    break;
  }
  const out: { rule: string; replaces?: number; badTag?: string } = { rule: rest };
  if (replaces !== undefined) out.replaces = replaces;
  if (badTag !== undefined) out.badTag = badTag;
  return out;
}

export function designMdFindings(file: string, text: string): Finding[] {
  const out: Finding[] = [];
  const err = (line: number, message: string) =>
    out.push(finding('design-md', file, message, { line }));
  const lines = text.split('\n');
  const headings = lines.map((l, i) => ({ l, line: i + 1 })).filter(({ l }) => l.startsWith('## '));
  const intent = headings.find((h) => h.l.trim() === '## Intent');
  const decisions = headings.find((h) => h.l.trim() === '## Decisions');
  if (!intent) err(1, 'section "## Intent" is missing');
  if (!decisions) err(1, 'section "## Decisions" is missing');
  for (const h of headings) {
    if (h !== intent && h !== decisions) err(h.line, `unexpected section "${h.l.trim()}"`);
  }
  if (!decisions) return out;
  const next = headings.find((h) => h.line > decisions.line);
  const end = next ? next.line - 1 : lines.length;
  let expected = 1;
  const struck = new Set<number>();
  const replaced: { n: number; line: number }[] = [];
  for (let line = decisions.line + 1; line <= end; line++) {
    const raw = lines[line - 1] as string;
    if (raw.trim() === '' || /^\s+\S/.test(raw)) continue;
    const m = BULLET.exec(raw) ?? STRUCK.exec(raw);
    if (!m) {
      err(line, 'a decision is "- **D<n>** (<YYYY-MM-DD>) [(proposed)] <rule>"');
      continue;
    }
    const n = Number(m[1]);
    if (STRUCK.test(raw) && !BULLET.test(raw)) struck.add(n);
    if (n !== expected)
      err(
        line,
        `decisions are numbered from 1 and never renumbered: expected D${expected}, found D${n}`,
      );
    expected = n + 1;
    if (!validDate(m[2] as string)) err(line, `${m[2]} is not a date`);
    const t = trailing(m[4] as string);
    if (t.rule === '') err(line, 'a decision states a rule');
    if (t.badTag) err(line, `tag ${t.badTag} does not name an item correctly`);
    if (t.replaces !== undefined) replaced.push({ n: t.replaces, line });
  }
  for (const r of replaced) {
    if (!struck.has(r.n)) err(r.line, `replaces D${r.n}, which is not a struck-through decision`);
  }
  return out;
}

// ---- pattern (FND §2.6) -------------------------------------------------------------------------

export const PATTERN_HEADINGS = [
  'Purpose',
  'Use when',
  'Do not use when',
  'Anatomy',
  'Variants',
  'States',
  'Behavior',
  'Accessibility',
  'Layer',
  'Adaptation',
];
export const PATTERN_FAMILIES = [
  'overlays',
  'feedback',
  'navigation',
  'forms',
  'data-display',
  'empty-states',
];

/** Splits on commas outside quotes and brackets. */
function splitTop(s: string): { parts: string[]; openQuote: boolean } {
  const parts: string[] = [];
  let depth = 0;
  let quote = '';
  let cur = '';
  for (const ch of s) {
    if (quote) {
      if (ch === quote) quote = '';
    } else if ((ch === '"' || ch === "'") && /(^|[[{,:])\s*$/.test(cur)) quote = ch;
    else if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') depth--;
    if (ch === ',' && depth === 0 && !quote) {
      parts.push(cur);
      cur = '';
    } else cur += ch;
  }
  parts.push(cur);
  return { parts, openQuote: quote !== '' };
}

function scalar(v: string): unknown {
  const t = v.trim();
  if (t.startsWith('[') && t.endsWith(']')) {
    return splitTop(t.slice(1, -1))
      .parts.map((s) => s.trim())
      .filter(Boolean)
      .map(unquote);
  }
  if (t.startsWith('{') && t.endsWith('}')) {
    const obj: Record<string, unknown> = {};
    for (const part of splitTop(t.slice(1, -1)).parts) {
      const i = part.indexOf(':');
      if (i > 0) obj[part.slice(0, i).trim()] = scalar(part.slice(i + 1));
    }
    return obj;
  }
  return unquote(t);
}
const unquote = (s: string) => s.replace(/^(["'])(.*)\1$/, '$2');

function hasUnterminatedQuote(value: string): boolean {
  const text = value.trim();
  const first = text[0];
  if (first === '"' || first === "'") return !text.includes(first, 1);
  return (first === '[' || first === '{') && splitTop(text).openQuote;
}

/** A small front matter reader: `key: value`, flow lists and maps, one level of indented block. */
export function parseFrontMatter(
  text: string,
  { rejectUnterminatedQuotes = false } = {},
):
  | { data: Record<string, unknown>; bodyLine: number; keyLines: Record<string, number> }
  | { error: string; unterminatedQuoteLine?: number } {
  const lines = text.split('\n');
  if (lines[0]?.trim() !== '---') return { error: 'the file starts with a front matter (---)' };
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
  if (end < 0) return { error: 'the front matter is not closed (---)' };
  const data: Record<string, unknown> = {};
  const keyLines: Record<string, number> = {};
  let key: string | undefined;
  let sub: string | undefined;
  const quoteError = (value: string, line: number) => {
    if (rejectUnterminatedQuotes && hasUnterminatedQuote(value)) {
      return {
        error: `unterminated quote in front matter on line ${line}`,
        unterminatedQuoteLine: line,
      };
    }
  };
  for (const [offset, raw] of lines.slice(1, end).entries()) {
    if (raw.trim() === '') continue;
    const line = offset + 2;
    const top = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(raw);
    if (top && !/^\s/.test(raw)) {
      const value = top[2] as string;
      const error = quoteError(value, line);
      if (error) return error;
      key = top[1] as string;
      keyLines[key] = line;
      sub = undefined;
      data[key] = value === '' ? undefined : scalar(value);
      continue;
    }
    const nested = /^\s+(?:- (.+)|([A-Za-z][\w-]*):\s*(.*))$/.exec(raw);
    if (!nested || key === undefined)
      return { error: `cannot read front matter line "${raw.trim()}"` };
    const value = (nested[1] ?? nested[3]) as string;
    const error = quoteError(value, line);
    if (error) return error;
    if (nested[1] !== undefined) {
      const item = unquote(value.trim());
      const holder = sub !== undefined ? (data[key] as Record<string, unknown>) : data;
      const name = sub ?? key;
      const list = Array.isArray(holder[name]) ? (holder[name] as unknown[]) : [];
      list.push(item);
      holder[name] = list;
    } else {
      const map = (typeof data[key] === 'object' && data[key] !== null ? data[key] : {}) as Record<
        string,
        unknown
      >;
      sub = undefined;
      if (value === '') sub = nested[2] as string;
      map[nested[2] as string] = scalar(value);
      data[key] = map;
    }
  }
  return { data, bodyLine: end + 2, keyLines };
}

export function patternFindings(model: Model, file: string, text: string): Finding[] {
  const out: Finding[] = [];
  const err = (line: number, message: string) =>
    out.push(finding('pattern', file, message, { line }));
  const name = /([^/]+)\.md$/.exec(file)?.[1] ?? '';
  if (!RE.kebab.test(name)) err(1, 'a pattern is named in kebab-case');
  const fm = parseFrontMatter(text, { rejectUnterminatedQuotes: true });
  if ('error' in fm) {
    if (fm.unterminatedQuoteLine !== undefined) {
      out.push(finding('schema', file, fm.error, { line: fm.unterminatedQuoteLine }));
    } else err(1, fm.error);
    return out;
  }
  for (const key of Object.keys(fm.data)) {
    if (key !== 'component' && key !== 'provenance') {
      err(fm.keyLines[key] ?? 2, `unknown front matter key "${key}"`);
    }
  }
  const prov = provenanceSchema.safeParse(fm.data.provenance);
  if (!prov.success) err(2, 'the front matter carries a provenance { source, from? }');
  const family = PATTERN_FAMILIES.includes(name);
  const component = fm.data.component;
  if (component !== undefined) {
    if (family) err(2, 'a family file has no component');
    else if (typeof component !== 'string' || !pascalName.safeParse(component).success) {
      err(2, '`component` is a component name');
    } else if (model.failed.kit.length === 0 && !(component in model.kit)) {
      err(2, `component ${component} is not in the kit`);
    }
  }
  const body = text
    .split('\n')
    .map((l, i) => ({ l, line: i + 1 }))
    .filter(({ line }) => line >= fm.bodyLine);
  if (family) {
    const hasTable = body.some(
      ({ l }, i) => /^\s*\|.*\|\s*$/.test(l) && /^\s*\|[\s:|-]+\|\s*$/.test(body[i + 1]?.l ?? ''),
    );
    if (!hasTable) err(fm.bodyLine, `${name} holds a decision table`);
    return out;
  }
  const present = new Set(
    body
      .map(({ l }) => /^#{1,6}\s+(.+?)\s*$/.exec(l)?.[1])
      .filter((h): h is string => h !== undefined),
  );
  for (const heading of PATTERN_HEADINGS) {
    if (!present.has(heading)) err(fm.bodyLine, `heading "${heading}" is missing`);
  }
  return out;
}
