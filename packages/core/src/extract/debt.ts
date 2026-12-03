import { colorDistance, fromHex, type Rgba } from './color.js';
import { CSS_NON_SPACING_LENGTH_DECLARATION } from './css.js';
import type { Inventory, InventoryItem } from './inventory.js';

export interface TextStyleUse {
  size: number | null;
  /** Why there is no size: the style sets none (it inherits one), or the expression is not a literal. */
  sizeNote: 'inherited' | 'unresolved' | null;
  unit: string;
  weight: number | null;
  family: string | null;
  uses: number;
  locations: string[];
}

export interface SpacingUse {
  value: number;
  unit: string;
  uses: number;
  /** `false` for a value off the 4 px grid, `null` for a unit with no px reading. */
  onGrid: boolean | null;
}

export interface ColorGroup {
  colors: { value: string; uses: number }[];
}

export interface Debt {
  textStyles: TextStyleUse[];
  spacing: SpacingUse[];
  colorGroups: ColorGroup[];
  /** Sets of components with the same parameters, then the strict subsets. */
  sameParams: string[][];
  subsets: { inner: string; outer: string }[];
  unresolved: { kind: string; raw: string; field?: string; locations: string[] }[];
}

const GRID = 4;
/** Alpha within 0.05 and a CIEDE2000 distance below 3 make two colors near-duplicates. */
const ALPHA_WITHIN = 0.05;
const DISTANCE_BELOW = 3;

const near = (n: number) => Math.abs(n / GRID - Math.round(n / GRID)) < 1e-9;

function onGrid(value: number, unit: string): boolean | null {
  if (unit === 'px') return near(value);
  if (unit === 'rem') return near(value * 16);
  return null;
}

function textStyles(items: InventoryItem[]): TextStyleUse[] {
  const byKey = new Map<string, TextStyleUse>();
  for (const item of items) {
    if (item.kind !== 'text-style' || item.name !== undefined) continue;
    const size = item.value as number | null;
    const unresolvedSize = item.unresolved?.fontSize !== undefined;
    // A style that sets none of size, weight and family (only a height, say) is no new style.
    if (size === null && !unresolvedSize && item.fontWeight === undefined && !item.fontFamily) {
      continue;
    }
    const sizeNote = size !== null ? null : unresolvedSize ? 'unresolved' : 'inherited';
    const unit = item.unit ?? 'px';
    const key = JSON.stringify([
      size,
      sizeNote,
      unit,
      item.fontWeight ?? null,
      item.fontFamily ?? null,
    ]);
    const known = byKey.get(key) ?? {
      size,
      sizeNote,
      unit,
      weight: item.fontWeight ?? null,
      family: item.fontFamily ?? null,
      uses: 0,
      locations: [],
    };
    known.uses += item.locations.length;
    known.locations.push(...item.locations);
    byKey.set(key, known);
  }
  return [...byKey.values()].sort(
    (a, b) =>
      (a.size ?? Number.POSITIVE_INFINITY) - (b.size ?? Number.POSITIVE_INFINITY) ||
      (a.weight ?? 0) - (b.weight ?? 0) ||
      (a.family ?? '').localeCompare(b.family ?? ''),
  );
}

function spacing(items: InventoryItem[]): SpacingUse[] {
  const byKey = new Map<string, SpacingUse>();
  for (const item of items) {
    if (
      item.kind !== 'length' ||
      item.name !== undefined ||
      typeof item.value !== 'number' ||
      CSS_NON_SPACING_LENGTH_DECLARATION.test(item.raw)
    )
      continue;
    const unit = item.unit ?? 'px';
    const key = `${item.value}${unit}`;
    const known = byKey.get(key) ?? {
      value: item.value,
      unit,
      uses: 0,
      onGrid: onGrid(item.value, unit),
    };
    known.uses += item.locations.length;
    byKey.set(key, known);
  }
  return [...byKey.values()].sort((a, b) => a.unit.localeCompare(b.unit) || a.value - b.value);
}

function colorGroups(items: InventoryItem[]): ColorGroup[] {
  const uses = new Map<string, number>();
  for (const item of items) {
    if (item.kind !== 'color' || typeof item.value !== 'string') continue;
    uses.set(item.value, (uses.get(item.value) ?? 0) + item.locations.length);
  }
  // Two colors that are near each other are in one group, and so are those near either of them.
  const values = [...uses.keys()].sort();
  const colors = values.map((v) => fromHex(v) as Rgba);
  const parent = values.map((_, i) => i);
  const find = (i: number): number => {
    let root = i;
    while (parent[root] !== root) root = parent[root] as number;
    parent[i] = root;
    return root;
  };
  for (let i = 0; i < values.length; i++) {
    for (let j = i + 1; j < values.length; j++) {
      const [a, b] = [colors[i] as Rgba, colors[j] as Rgba];
      if (Math.abs(a.a - b.a) / 255 > ALPHA_WITHIN) continue;
      if (colorDistance(a, b) < DISTANCE_BELOW) parent[find(j)] = find(i);
    }
  }
  const groups = new Map<number, string[]>();
  values.forEach((v, i) => {
    groups.set(find(i), [...(groups.get(find(i)) ?? []), v]);
  });
  return [...groups.values()]
    .filter((g) => g.length > 1)
    .map((g) => ({ colors: g.map((value) => ({ value, uses: uses.get(value) as number })) }));
}

function components(items: InventoryItem[]): Pick<Debt, 'sameParams' | 'subsets'> {
  const all = items
    .filter((i) => i.kind === 'component' && (i.params?.length ?? 0) > 0)
    .map((i) => ({ name: i.name as string, params: new Set(i.params) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const bySet = new Map<string, string[]>();
  for (const c of all) {
    const key = [...c.params].sort().join(',');
    bySet.set(key, [...(bySet.get(key) ?? []), c.name]);
  }
  const sameParams = [...bySet.values()].filter((g) => g.length > 1);
  const subsets: Debt['subsets'] = [];
  for (const inner of all) {
    for (const outer of all) {
      if (
        outer.params.size > inner.params.size &&
        [...inner.params].every((p) => outer.params.has(p))
      ) {
        subsets.push({ inner: inner.name, outer: outer.name });
      }
    }
  }
  return { sameParams, subsets };
}

function unresolved(items: InventoryItem[]): Debt['unresolved'] {
  const out: Debt['unresolved'] = [];
  for (const item of items) {
    if (item.kind === 'component' || item.kind === 'text-style') {
      for (const [field, raw] of Object.entries(item.unresolved ?? {})) {
        out.push({ kind: item.kind, raw, field, locations: item.locations });
      }
    } else if (item.value === null)
      out.push({ kind: item.kind, raw: item.raw, locations: item.locations });
  }
  return out.sort((a, b) => a.raw.localeCompare(b.raw) || a.kind.localeCompare(b.kind));
}

/** What the inventory says about the product's design debt (FND §6.2), computed by code. */
export function computeDebt(inventory: Inventory): Debt {
  const items = inventory.items;
  return {
    textStyles: textStyles(items),
    spacing: spacing(items),
    colorGroups: colorGroups(items),
    ...components(items),
    unresolved: unresolved(items),
  };
}

const MAX_LOCATIONS = 5;
const where = (locations: string[]) =>
  locations.length > MAX_LOCATIONS
    ? `${locations.slice(0, MAX_LOCATIONS).join(', ')} and ${locations.length - MAX_LOCATIONS} more`
    : locations.join(', ');
const code = (text: string) => `\`${text.replace(/`/g, "'")}\``;

/** `design/extract/debt.md`. */
export function renderDebt(inventory: Inventory): string {
  const debt = computeDebt(inventory);
  const lines: string[] = ['# Extraction debt', ''];
  lines.push(
    `Computed from \`inventory.json\` (${inventory.items.length} items, ${inventory.skipped.length} files skipped). Rewritten by \`studio extract\`.`,
    '',
  );
  lines.push(`## Text styles: ${debt.textStyles.length} distinct`, '');
  if (debt.textStyles.length === 0) lines.push('None.', '');
  else {
    lines.push('| size | weight | family | uses | first at |', '|---|---|---|---|---|');
    for (const s of debt.textStyles) {
      lines.push(
        `| ${s.size === null ? (s.sizeNote === 'inherited' ? 'inherited' : '?') : `${s.size}${s.unit === 'px' ? '' : s.unit}`} | ${s.weight ?? '-'} | ${s.family ?? '-'} | ${s.uses} | ${s.locations[0]} |`,
      );
    }
    lines.push('');
  }
  const off = debt.spacing.filter((s) => s.onGrid === false);
  lines.push(
    `## Spacing: ${debt.spacing.length} distinct values, ${off.length} off the ${GRID} px grid`,
    '',
  );
  if (debt.spacing.length === 0) lines.push('None.', '');
  else {
    lines.push('| value | uses | grid |', '|---|---|---|');
    for (const s of debt.spacing) {
      const grid = s.onGrid === null ? 'n/a' : s.onGrid ? 'on' : 'OFF';
      lines.push(`| ${s.value}${s.unit} | ${s.uses} | ${grid} |`);
    }
    lines.push('');
  }
  lines.push(`## Near-duplicate colors: ${debt.colorGroups.length} groups`, '');
  lines.push(
    `Alpha within ${ALPHA_WITHIN} and CIEDE2000 below ${DISTANCE_BELOW}; a color near either of two others joins their group.`,
    '',
  );
  debt.colorGroups.forEach((g, n) => {
    lines.push(`${n + 1}. ${g.colors.map((c) => `${code(c.value)} (${c.uses})`).join(', ')}`);
  });
  if (debt.colorGroups.length > 0) lines.push('');
  lines.push(
    `## Components with the same or nested parameters: ${debt.sameParams.length} same, ${debt.subsets.length} nested`,
    '',
  );
  lines.push(
    "A component is nested in another when all its parameters are among the other's; `key` is not counted.",
    '',
  );
  for (const g of debt.sameParams) lines.push(`- same parameters: ${g.map(code).join(', ')}`);
  for (const s of debt.subsets) lines.push(`- ${code(s.inner)} is a subset of ${code(s.outer)}`);
  if (debt.sameParams.length + debt.subsets.length > 0) lines.push('');
  lines.push(`## Expressions not resolved: ${debt.unresolved.length}`, '');
  for (const u of debt.unresolved) {
    lines.push(
      `- ${u.kind}${u.field ? ` ${u.field}` : ''} ${code(u.raw)} at ${where(u.locations)}`,
    );
  }
  if (debt.unresolved.length > 0) lines.push('');
  return `${lines.join('\n').replace(/\n+$/, '')}\n`;
}
