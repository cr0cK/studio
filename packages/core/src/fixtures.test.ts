import { describe, expect, test } from 'vitest';
import { checkModel, DERIVED_SET_NAMES, deriveFixtureSets, renderFixtureFile } from './index.js';
import type { DataRecord, Entity } from './schema/files.js';
import { editJson, errors, type Json, notesModel } from './test-support.js';

const views = { ref: [], row: [], card: [], header: [] };
const entity: Entity = {
  label: 'Item',
  icon: 'note',
  hue: 'primary',
  fields: {
    id: { type: 'string', unique: true },
    name: { type: 'string' },
    short: { type: 'string' },
    note: { type: 'string', optional: true },
    blank: { type: 'string', optional: true },
    groupId: { type: 'string', key: true, ref: 'folder' },
    code: { type: 'string', unique: true },
    serial: { type: 'number', unique: true },
    due: { type: 'date', unique: true },
    stars: { type: 'number' },
    flag: { type: 'boolean', optional: true },
    kind: { type: 'enum', values: ['a', 'b'] },
  },
  views,
  provenance: { source: 'hand' },
};

const typical: DataRecord[] = [
  {
    id: 'i-1',
    name: 'Groceries',
    short: 'a',
    note: 'Milk and eggs',
    blank: '',
    groupId: 'folder-1',
    code: 'AB',
    serial: 7,
    due: '2026-01-30',
    stars: 3,
    flag: true,
    kind: 'a',
  },
  {
    id: 'i-2',
    name: 'Trip',
    short: 'b',
    groupId: 'folder-2',
    code: 'CD',
    serial: 12,
    due: '2026-02-27',
    stars: 4,
    kind: 'b',
  },
  {
    id: 'i-3',
    name: 'Tiny habits and a long enough title to be past forty code points',
    short: 'c',
    groupId: 'folder-1',
    code: 'EF',
    serial: 9,
    due: '2026-02-01',
    stars: 5,
    kind: 'a',
  },
];

const sets = deriveFixtureSets(entity, typical);
const points = (s: unknown) => Array.from(String(s)).length;

describe('derived fixture sets (FND §2.4)', () => {
  test('the five derived sets, in order', () => {
    expect(DERIVED_SET_NAMES).toEqual(['empty', 'long', 'many', 'sparse', 'i18n']);
    expect(Object.keys(sets)).toEqual([...DERIVED_SET_NAMES]);
  });

  test('empty has no record', () => {
    expect(sets.empty).toEqual([]);
  });

  describe('long', () => {
    test('a short string is repeated to 40 characters, its first 40 spaces made hyphens', () => {
      const short = sets.long.map((r) => r.short);
      // 'a a a ...' reaches 40 characters at 21 copies (41 characters): 40 hyphenated, then 'a'.
      expect(short[0]).toBe(`${'a-'.repeat(20)}a`);
      expect(short[1]).toBe(`${'b-'.repeat(20)}b`);
      expect(points(short[0])).toBe(41);
      expect(String(short[0]).slice(0, 40)).not.toContain(' ');
    });

    test('a string already past 40 characters is tripled, and its first 40 are hyphenated', () => {
      const name = String(typical[2]?.name);
      const out = String(sets.long[2]?.name);
      expect(points(out)).toBeGreaterThanOrEqual(3 * points(name));
      const head = Array.from(out).slice(0, 40).join('');
      expect(head).toBe(
        Array.from(`${name} ${name} ${name}`).slice(0, 40).join('').replaceAll(' ', '-'),
      );
      expect(out.slice(head.length)).toContain(' ');
    });

    test('an empty string, optional fields that are absent, and other types stay as they are', () => {
      expect(sets.long[0]?.blank).toBe('');
      expect(sets.long[1]).not.toHaveProperty('note');
      expect(sets.long[0]?.serial).toBe(7);
      expect(sets.long[0]?.kind).toBe('a');
      expect(sets.long[0]?.flag).toBe(true);
    });

    test('key, unique and id strings are not repeated', () => {
      for (const [i, record] of sets.long.entries()) {
        expect(record.id).toBe(typical[i]?.id);
        expect(record.groupId).toBe(typical[i]?.groupId);
        expect(record.code).toBe(typical[i]?.code);
      }
    });

    test('lengths count code points, not UTF-16 units', () => {
      const emoji = deriveFixtureSets(entity, [{ ...typical[0], name: '😀' } as DataRecord]);
      expect(points(emoji.long[0]?.name)).toBe(41);
      expect(
        Array.from(String(emoji.long[0]?.name))
          .slice(0, 40)
          .every((c) => c !== ' '),
      ).toBe(true);
    });
  });

  describe('many', () => {
    const many = sets.many;
    test('500 records cycling through typical', () => {
      expect(many).toHaveLength(500);
      expect(many[3]?.name).toBe('Groceries');
      expect(many[499]?.name).toBe('Trip');
    });

    test('id and a unique string get the suffix -<n>', () => {
      expect(many[0]?.id).toBe('i-1-1');
      expect(many[3]?.id).toBe('i-1-4');
      expect(many[499]?.code).toBe('CD-500');
    });

    test('a unique number is typical largest plus n', () => {
      expect(many[0]?.serial).toBe(12 + 1);
      expect(many[499]?.serial).toBe(12 + 500);
    });

    test('a unique date is typical latest plus n days', () => {
      expect(many[0]?.due).toBe('2026-02-28');
      expect(many[1]?.due).toBe('2026-03-01');
      expect(many[499]?.due).toBe('2027-07-12');
    });

    test('key fields and the others keep their values, so groups and joins hold', () => {
      expect(many[0]?.groupId).toBe('folder-1');
      expect(many[1]?.groupId).toBe('folder-2');
      expect(many[0]?.stars).toBe(3);
      expect(many[1]).not.toHaveProperty('note');
    });

    test('every unique field is distinct', () => {
      for (const key of ['id', 'code', 'serial', 'due']) {
        expect(new Set(many.map((r) => r[key])).size, key).toBe(500);
      }
    });
  });

  test('sparse removes every optional field', () => {
    for (const record of sets.sparse) {
      expect(record).not.toHaveProperty('note');
      expect(record).not.toHaveProperty('blank');
      expect(record).not.toHaveProperty('flag');
    }
    expect(sets.sparse).toHaveLength(3);
    expect(sets.sparse[0]).toMatchObject({ id: 'i-1', name: 'Groceries', groupId: 'folder-1' });
  });

  describe('i18n', () => {
    test('free strings get a space and accented filler, 30 % longer rounded up', () => {
      expect(sets.i18n[0]?.name).toBe('Groceries àé');
      expect(points(sets.i18n[0]?.name)).toBe(Math.ceil(9 * 1.3));
      expect(sets.i18n[0]?.note).toBe(
        `Milk and eggs ${'àéîõü'.repeat(2)}`.slice(0, Math.ceil(13 * 1.3)),
      );
      expect(points(sets.i18n[0]?.note)).toBe(Math.ceil(13 * 1.3));
    });

    test('a one-character string becomes two characters', () => {
      expect(sets.i18n[0]?.short).toBe('a ');
    });

    test('empty, key, unique and id strings and other types stay as they are', () => {
      expect(sets.i18n[0]?.blank).toBe('');
      expect(sets.i18n[0]).toMatchObject({
        id: 'i-1',
        groupId: 'folder-1',
        code: 'AB',
        serial: 7,
        due: '2026-01-30',
        kind: 'a',
        flag: true,
      });
    });

    test('the text is NFC', () => {
      for (const record of sets.i18n) {
        expect(String(record.name).normalize('NFC')).toBe(record.name);
      }
    });
  });

  test('derivation does not change typical', () => {
    const before = JSON.stringify(typical);
    deriveFixtureSets(entity, typical);
    expect(JSON.stringify(typical)).toBe(before);
  });
});

describe('the fixture file', () => {
  const current = { typical, extra: [typical[0] as DataRecord], empty: [typical[0] as DataRecord] };

  test('typical first, then the derived sets rewritten whole, then any other set', () => {
    const out = renderFixtureFile(entity, current);
    if (!out.ok) throw new Error(out.message);
    const file = JSON.parse(out.text) as Record<string, DataRecord[]>;
    expect(Object.keys(file)).toEqual(['typical', ...DERIVED_SET_NAMES, 'extra']);
    expect(file.empty).toEqual([]);
    expect(file.extra).toEqual([typical[0]]);
    expect(out.text.endsWith('}\n')).toBe(true);
    expect(out.text).toContain('\n  "typical": [\n    {\n      "id"');
  });

  test('is byte-identical across two runs, and when run on its own output', () => {
    const first = renderFixtureFile(entity, current);
    const second = renderFixtureFile(entity, current);
    if (!first.ok || !second.ok) throw new Error('no output');
    expect(second.text).toBe(first.text);
    const again = renderFixtureFile(entity, JSON.parse(first.text));
    if (!again.ok) throw new Error(again.message);
    expect(again.text).toBe(first.text);
  });

  test('refuses a file with no typical records', () => {
    expect(renderFixtureFile(entity, { empty: [] })).toEqual({
      ok: false,
      message: 'has no `typical` set to derive from',
    });
    expect(renderFixtureFile(entity, { typical: [] }).ok).toBe(false);
  });
});

describe('derived sets of the demo model', () => {
  test('pass the fixture check, ref fields included, and the many set has 500 records', () => {
    let files = notesModel();
    const model = JSON.parse(files['design/entities.json'] as string) as Record<string, Entity>;
    for (const [name, def] of Object.entries(model)) {
      const path = `design/data/${name}.json`;
      const out = renderFixtureFile(def, JSON.parse(files[path] as string));
      if (!out.ok) throw new Error(out.message);
      files = { ...files, [path]: out.text };
    }
    const note = JSON.parse(files['design/data/note.json'] as string) as Record<string, unknown[]>;
    expect(note.many).toHaveLength(500);
    expect(errors(checkModel(files).findings).filter((f) => f.check === 'fixture')).toEqual([]);
  });

  test('a ref that names no record of typical is still a fixture finding in a derived set', () => {
    const files = editJson(notesModel(), 'design/data/note.json', (j: Json) => {
      j.many = [{ ...j.typical[0], folderId: 'folder-99' }];
    });
    expect(errors(checkModel(files).findings).map((f) => f.check)).toContain('fixture');
  });
});
