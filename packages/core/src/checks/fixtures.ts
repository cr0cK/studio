import { type Finding, finding, pointerOf } from '../finding.js';
import { FILES, type Model } from '../model.js';
import { own } from '../own.js';
import type { Field } from '../schema/files.js';

export const DERIVED_SETS = ['empty', 'long', 'many', 'sparse', 'i18n'];

function validDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function typeProblem(field: Field, value: unknown): string | undefined {
  switch (field.type) {
    case 'string':
      if (typeof value !== 'string') return 'expected a string';
      return value.normalize('NFC') === value ? undefined : 'text is NFC';
    case 'number':
      return typeof value === 'number' ? undefined : 'expected a number';
    case 'boolean':
      return typeof value === 'boolean' ? undefined : 'expected a boolean';
    case 'date':
      return typeof value === 'string' && validDate(value)
        ? undefined
        : 'expected a date YYYY-MM-DD';
    case 'enum':
      return typeof value === 'string' && field.values?.includes(value)
        ? undefined
        : `expected one of ${(field.values ?? []).join(', ')}`;
  }
}

/** `fixture` (FND §2.4). */
export function fixtureFindings(model: Model): Finding[] {
  const out: Finding[] = [];
  const entities = model.entities;
  if (!entities) return out;
  for (const [name, entity] of Object.entries(entities)) {
    const data = own(model.data, name);
    if (!data) {
      if (model.failed.data.includes(`design/data/${name}.json`)) continue;
      out.push(
        finding('fixture', FILES.entities, `entity ${name} has no design/data/${name}.json`, {
          pointer: pointerOf([name]),
        }),
      );
      continue;
    }
    const { file, sets } = data;
    const typical = sets.typical;
    if (!typical || typical.length < 3) {
      out.push(
        finding('fixture', file, 'the typical set has at least 3 records', { pointer: '/typical' }),
      );
    }
    for (const [setName, records] of Object.entries(sets)) {
      const seen = new Map<string, Set<string>>();
      records.forEach((record, i) => {
        const at = (key?: string) =>
          pointerOf(key === undefined ? [setName, i] : [setName, i, key]);
        for (const key of Object.keys(record)) {
          if (!Object.hasOwn(entity.fields, key)) {
            out.push(
              finding('fixture', file, `"${key}" is not a field of ${name}`, { pointer: at(key) }),
            );
          }
        }
        for (const [key, field] of Object.entries(entity.fields)) {
          const value = Object.hasOwn(record, key) ? record[key] : undefined;
          if (value === undefined) {
            if (!field.optional) {
              out.push(finding('fixture', file, `field "${key}" is required`, { pointer: at() }));
            }
            continue;
          }
          const problem = typeProblem(field, value);
          if (problem) {
            out.push(finding('fixture', file, `field "${key}": ${problem}`, { pointer: at(key) }));
            continue;
          }
          if (field.unique) {
            const set = seen.get(key) ?? new Set<string>();
            seen.set(key, set);
            if (set.has(String(value))) {
              out.push(
                finding('fixture', file, `field "${key}" is unique: ${String(value)} repeats`, {
                  pointer: at(key),
                }),
              );
            }
            set.add(String(value));
          }
          if (field.ref && field.key) {
            const target = own(model.data, field.ref);
            if (!target) continue;
            const targetSet = DERIVED_SETS.includes(setName) ? 'typical' : setName;
            const ids = own(target.sets, targetSet)?.map((r) => r.id) ?? [];
            if (!ids.includes(value)) {
              out.push(
                finding(
                  'fixture',
                  file,
                  `"${key}" names no ${field.ref} of the ${targetSet} set: ${String(value)}`,
                  {
                    pointer: at(key),
                  },
                ),
              );
            }
          }
        }
      });
    }
  }
  return out;
}
