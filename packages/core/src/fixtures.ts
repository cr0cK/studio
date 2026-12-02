import type { DataFile, DataRecord, Entity, Field } from './schema/files.js';

/** The fixture sets `studio fixtures` derives from `typical`, in the order they are written. */
export const DERIVED_SET_NAMES = ['empty', 'long', 'many', 'sparse', 'i18n'] as const;

const MANY_COUNT = 500;
const LONG_MIN = 40;
const I18N_FILLER = 'àéîõü'.normalize('NFC');
const DAY_MS = 86_400_000;
const LAST_DAY = Date.UTC(9999, 11, 31);

/** Lengths count Unicode code points (FND §2.4). */
const points = (text: string): string[] => Array.from(text);

/** A `string` field the length stress sets rewrite: not `key`, not `unique`, not `id`. */
function isFreeText(name: string, field: Field): boolean {
  return field.type === 'string' && !field.key && !field.unique && name !== 'id';
}

/** Each free `string` value, when not empty, goes through `edit`; the other fields are kept. */
function mapFreeText(
  entity: Entity,
  records: readonly DataRecord[],
  edit: (value: string) => string,
): DataRecord[] {
  return records.map((record) => {
    const out: DataRecord = { ...record };
    for (const [name, field] of Object.entries(entity.fields)) {
      const value = own(out, name);
      if (typeof value === 'string' && value !== '' && isFreeText(name, field)) {
        out[name] = edit(value).normalize('NFC');
      }
    }
    return out;
  });
}

/** `long`: repeated, separated by spaces, until 3 times as long and 40 characters or more. */
function longText(value: string): string {
  const length = points(value).length;
  const target = Math.max(3 * length, LONG_MIN);
  let text = value;
  while (points(text).length < target) text = `${text} ${value}`;
  const chars = points(text);
  return [
    ...chars.slice(0, LONG_MIN).map((c) => (c === ' ' ? '-' : c)),
    ...chars.slice(LONG_MIN),
  ].join('');
}

/** `i18n`: a space and accented filler, cut so the text is 30 % longer, rounded up. */
function i18nText(value: string): string {
  const length = points(value).length;
  const target = Math.ceil((length * 13) / 10);
  const filler = I18N_FILLER.repeat(Math.ceil(target / points(I18N_FILLER).length));
  return points(`${value} ${filler}`).slice(0, target).join('');
}

/** A value of a record, when the record has it: a field named `constructor` is plain data. */
function own(record: DataRecord, name: string): DataRecord[string] | undefined {
  return Object.hasOwn(record, name) ? record[name] : undefined;
}

/** `date` plus `days` as a `YYYY-MM-DD` date, or undefined past the last year (9999). */
function addDays(date: string, days: number): string | undefined {
  const time = Date.parse(`${date}T00:00:00Z`) + days * DAY_MS;
  return Number.isNaN(time) || time > LAST_DAY
    ? undefined
    : new Date(time).toISOString().slice(0, 10);
}

/**
 * `many`: 500 records cycling through `typical`, unique fields made distinct. Throws a
 * `RangeError` when a unique number or date cannot take 500 more distinct values in its format.
 */
function manyRecords(entity: Entity, typical: readonly DataRecord[]): DataRecord[] {
  const largest = new Map<string, number>();
  const latest = new Map<string, string>();
  for (const [name, field] of Object.entries(entity.fields)) {
    if (!field.unique) continue;
    for (const record of typical) {
      const value = own(record, name);
      if (field.type === 'number' && typeof value === 'number') {
        largest.set(name, Math.max(largest.get(name) ?? value, value));
      } else if (field.type === 'date' && typeof value === 'string') {
        const current = latest.get(name);
        if (current === undefined || value > current) latest.set(name, value);
      }
    }
    // Each of the 500 values must exist in the format: finite, and strictly above the last.
    const top = largest.get(name);
    for (let n = 1; top !== undefined && n <= MANY_COUNT; n++) {
      if (!(top + n > top + (n - 1)) || !Number.isFinite(top + n)) {
        throw new RangeError(`unique number "${name}": ${top} plus ${MANY_COUNT} is not exact`);
      }
    }
    const last = latest.get(name);
    if (
      last !== undefined &&
      addDays(last, MANY_COUNT) === undefined &&
      !Number.isNaN(Date.parse(last))
    ) {
      throw new RangeError(
        `unique date "${name}": ${last} plus ${MANY_COUNT} days is past 9999-12-31`,
      );
    }
  }
  const out: DataRecord[] = [];
  for (let n = 1; n <= MANY_COUNT; n++) {
    const record: DataRecord = { ...(typical[(n - 1) % typical.length] as DataRecord) };
    for (const [name, field] of Object.entries(entity.fields)) {
      const value = own(record, name);
      if (value === undefined || !(field.unique || name === 'id')) continue;
      if (field.type === 'string') record[name] = `${String(value)}-${n}`;
      else if (field.type === 'number') record[name] = (largest.get(name) ?? 0) + n;
      else if (field.type === 'date') record[name] = addDays(latest.get(name) ?? '', n) ?? value;
    }
    out.push(record);
  }
  return out;
}

/** `sparse`: every optional field removed. */
function sparseRecords(entity: Entity, typical: readonly DataRecord[]): DataRecord[] {
  return typical.map((record) => {
    const out: DataRecord = { ...record };
    for (const [name, field] of Object.entries(entity.fields)) if (field.optional) delete out[name];
    return out;
  });
}

/**
 * The derived sets of an entity from its `typical` set (FND §2.4), deterministic: the same
 * `typical` gives the same sets, byte for byte once written.
 */
export function deriveFixtureSets(
  entity: Entity,
  typical: readonly DataRecord[],
): Record<(typeof DERIVED_SET_NAMES)[number], DataRecord[]> {
  return {
    empty: [],
    long: mapFreeText(entity, typical, longText),
    many: manyRecords(entity, typical),
    sparse: sparseRecords(entity, typical),
    i18n: mapFreeText(entity, typical, i18nText),
  };
}

/**
 * The content of `design/data/<entity>.json` after `studio fixtures`: `typical`, then the derived
 * sets, rewritten whole; any other set is kept after them as it is.
 */
export function renderFixtureFile(
  entity: Entity,
  current: DataFile,
): { ok: true; text: string } | { ok: false; message: string } {
  const typical = current.typical;
  if (!typical || typical.length === 0) {
    return { ok: false, message: 'has no `typical` set to derive from' };
  }
  let derived: ReturnType<typeof deriveFixtureSets>;
  try {
    derived = deriveFixtureSets(entity, typical);
  } catch (error) {
    if (error instanceof RangeError) return { ok: false, message: error.message };
    throw error;
  }
  const kept = Object.entries(current).filter(
    ([name]) => name !== 'typical' && !(DERIVED_SET_NAMES as readonly string[]).includes(name),
  );
  const file: DataFile = Object.fromEntries([
    ['typical', typical],
    ...Object.entries(derived),
    ...kept,
  ]);
  return { ok: true, text: `${JSON.stringify(file, null, 2)}\n` };
}

/**
 * The model's files with the derived sets taken out of every `design/data/<entity>.json`: they are
 * rewritten whole, so what they hold (even an invalid value) is never read. A file that is not a
 * JSON object is kept as it is, for the loader to report.
 */
export function withoutDerivedSets(
  files: Readonly<Record<string, string>>,
): Record<string, string> {
  const out: Record<string, string> = { ...files };
  for (const [path, text] of Object.entries(files)) {
    if (!/^design\/data\/[^/]+\.json$/.test(path)) continue;
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      continue;
    }
    if (typeof json !== 'object' || json === null || Array.isArray(json)) continue;
    const kept = Object.fromEntries(
      Object.entries(json).filter(
        ([name]) => !(DERIVED_SET_NAMES as readonly string[]).includes(name),
      ),
    );
    out[path] = `${JSON.stringify(kept, null, 2)}\n`;
  }
  return out;
}
