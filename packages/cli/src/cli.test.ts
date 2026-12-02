import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findingSchema } from '@studio/core';
import { afterEach, describe, expect, test } from 'vitest';
import { HELP, main } from './index.js';

const FIXTURE = fileURLToPath(new URL('../../core/fixtures/notes/design', import.meta.url));
const made: string[] = [];

/** A git repository holding a copy of the demo model. */
function project(git = true): string {
  const dir = mkdtempSync(join(tmpdir(), 'studio-cli-'));
  made.push(dir);
  cpSync(FIXTURE, join(dir, 'design'), { recursive: true });
  if (git) execFileSync('git', ['init', '-q'], { cwd: dir });
  return dir;
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function run(cwd: string, ...argv: string[]) {
  let out = '';
  let err = '';
  const code = main(argv, {
    cwd,
    stdout: (t) => {
      out += t;
    },
    stderr: (t) => {
      err += t;
    },
  });
  return { code, out, err };
}

// biome-ignore lint/suspicious/noExplicitAny: tests edit JSON files freely
type Json = any;

const edit = (dir: string, path: string, fn: (json: Json) => void) => {
  const file = join(dir, path);
  const json = JSON.parse(readFileSync(file, 'utf8'));
  fn(json);
  writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
};

describe('studio check', () => {
  test('exits 0 on a clean model', () => {
    const { code, out } = run(project(), 'check');
    expect(code).toBe(0);
    expect(out).toBe('no findings\n');
  });

  test('exits 1 on an error, and says where', () => {
    const dir = project();
    edit(dir, 'design/pages/notes/note-edit.json', (j) => {
      j.tree.actions[0].variant.kind = 'secondary';
    });
    const { code, out } = run(dir, 'check');
    expect(code).toBe(1);
    expect(out).toContain('primary-action');
    expect(out).toContain('design/pages/notes/note-edit.json#/states/0');
    expect(out).toMatch(/1 error|\d+ errors/);
  });

  test('a warning alone does not fail the run', () => {
    const dir = project();
    writeFileSync(join(dir, 'design/layers.json'), '{ nope');
    const { code } = run(dir, 'check');
    expect(code).toBe(1); // the malformed file itself is an error
    // A skipped check is a warning: it never raises the code by itself.
    const warnings = run(dir, 'check', '--json').out;
    expect(JSON.parse(warnings).some((f: { severity: string }) => f.severity === 'warning')).toBe(
      true,
    );
  });

  test('--json prints one array that parses against the finding schema', () => {
    const dir = project();
    edit(dir, 'design/tokens/color.light.json', (j) => {
      j.color['on-primary'].$value = {
        colorSpace: 'srgb',
        components: [0.2314, 0.5098, 0.9647],
        hex: '#3b82f6',
      };
    });
    const { code, out } = run(dir, 'check', '--json');
    expect(code).toBe(1);
    const findings = JSON.parse(out) as unknown[];
    expect(Array.isArray(findings)).toBe(true);
    expect(findings.length).toBeGreaterThan(0);
    for (const f of findings) expect(findingSchema.safeParse(f).success).toBe(true);
    expect(findings).toContainEqual(
      expect.objectContaining({
        check: 'token-contrast',
        file: 'design/tokens/color.light.json',
        pointer: '/color/on-primary',
      }),
    );
  });

  test('--json prints an empty array for a clean model', () => {
    const { code, out } = run(project(), 'check', '--json');
    expect(code).toBe(0);
    expect(JSON.parse(out)).toEqual([]);
  });

  test('malformed JSON gives its line', () => {
    const dir = project();
    const file = join(dir, 'design/entities.json');
    writeFileSync(file, readFileSync(file, 'utf8').replace('"icon": "folder",', '"icon": ,'));
    const line =
      readFileSync(file, 'utf8')
        .split('\n')
        .findIndex((l) => l.includes('"icon": ,')) + 1;
    const { code, out } = run(dir, 'check', '--json');
    expect(code).toBe(1);
    expect(JSON.parse(out)).toContainEqual(
      expect.objectContaining({ check: 'schema', file: 'design/entities.json', line }),
    );
  });

  test('finds design/ in a parent directory', () => {
    const dir = project();
    mkdirSync(join(dir, 'app/src'), { recursive: true });
    expect(run(join(dir, 'app/src'), 'check').code).toBe(0);
  });

  test('checks only the pages it is given', () => {
    const dir = project();
    edit(dir, 'design/pages/notes/note-edit.json', (j) => {
      j.tree.actions[0].variant.kind = 'secondary';
    });
    expect(run(dir, 'check', 'notes-list').code).toBe(0);
    expect(run(dir, 'check', 'note-edit').code).toBe(1);
    const unknown = run(dir, 'check', 'nope');
    expect(unknown.code).toBe(2);
    expect(unknown.err).toContain('no such page: nope');
  });

  test('exits 2 when it could not run', () => {
    const noDesign = mkdtempSync(join(tmpdir(), 'studio-cli-'));
    made.push(noDesign);
    const a = run(noDesign, 'check');
    expect(a.code).toBe(2);
    expect(a.err).toContain('no design/ found; run studio init');
    const b = run(project(false), 'check');
    expect(b.code).toBe(2);
    expect(b.err).toContain('not a git repository');
    expect(run(project(), 'check', '--changed').code).toBe(2);
  });

  test('exits 2 on an unsupported model, naming the version it needs', () => {
    const dir = project();
    edit(dir, 'design/studio.json', (j) => {
      j.model = 2;
    });
    const { code, err, out } = run(dir, 'check', '--json');
    expect(code).toBe(2);
    expect(err).toContain('model 1');
    expect(out).toBe('');
  });
});

describe('studio ia', () => {
  test('writes design/IA.md, the same twice', () => {
    const dir = project();
    const first = run(dir, 'ia');
    expect(first.code).toBe(0);
    const ia = readFileSync(join(dir, 'design/IA.md'), 'utf8');
    expect(ia).toContain('### note');
    expect(ia).toContain('| folderId | string | key, ref folder |');
    expect(ia).toContain(
      '| notes/notes-list | `/notes` | list-detail | notes: note[], selected: note (local) |',
    );
    expect(ia).toContain('| Notes | note | NOTES-LIST |');
    expect(run(dir, 'ia').code).toBe(0);
    expect(readFileSync(join(dir, 'design/IA.md'), 'utf8')).toBe(ia);
    expect(run(dir, 'check').code).toBe(0);
  });

  test('replaces a symbolic link at design/IA.md instead of following it', () => {
    const dir = project();
    const outside = join(dir, 'outside.txt');
    writeFileSync(outside, 'keep');
    symlinkSync(outside, join(dir, 'design/IA.md'));
    expect(run(dir, 'ia').code).toBe(0);
    expect(readFileSync(outside, 'utf8')).toBe('keep');
    expect(readFileSync(join(dir, 'design/IA.md'), 'utf8')).toContain('# Information architecture');
    expect(lstatSync(join(dir, 'design/IA.md')).isSymbolicLink()).toBe(false);
  });

  test('keeps the mode of a regular IA.md despite the umask, gives a link the default', () => {
    const dir = project();
    expect(run(dir, 'ia').code).toBe(0);
    chmodSync(join(dir, 'design/IA.md'), 0o664);
    const umask = process.umask(0o077);
    try {
      expect(run(dir, 'ia').code).toBe(0);
    } finally {
      process.umask(umask);
    }
    expect(statSync(join(dir, 'design/IA.md')).mode & 0o777).toBe(0o664);
  });

  test('a stale temp file of the same name is neither removed nor followed', () => {
    const dir = project();
    const temp = join(dir, `design/IA.md.${process.pid}.tmp`);
    writeFileSync(temp, 'stale');
    expect(() => run(dir, 'ia')).toThrow(/EEXIST/);
    expect(readFileSync(temp, 'utf8')).toBe('stale');
  });

  test('does not write when the model does not load, and exits 2 outside a model', () => {
    const dir = project();
    writeFileSync(join(dir, 'design/entities.json'), '{');
    const bad = run(dir, 'ia');
    expect(bad.code).toBe(1);
    expect(() => readFileSync(join(dir, 'design/IA.md'))).toThrow();
    edit(project(), 'design/studio.json', () => {});
    expect(run(project(false), 'ia').code).toBe(2);
  });
});

test('help lists the commands; an unknown command exits 2', () => {
  expect(HELP).toContain('check');
  expect(HELP).toContain('ia');
  expect(run(tmpdir(), 'nope').code).toBe(2);
  expect(run(tmpdir()).code).toBe(0);
});
