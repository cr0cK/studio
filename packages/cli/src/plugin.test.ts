import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { HELP } from './index.js';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const PLUGIN = join(ROOT, 'plugin');
const WORKERS = ['tokens', 'entities', 'kit', 'layout', 'page'];
const WORKER_TOOLS = ['activity', 'render', 'check', 'impact', 'entities', 'archetypes'];

function frontMatter(text: string): Record<string, string> {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  expect(m, 'front matter').not.toBeNull();
  return Object.fromEntries(
    (m?.[1] ?? '').split('\n').map((l) => {
      const key = l.slice(0, l.indexOf(':'));
      const value = l.slice(l.indexOf(':') + 2);
      // A plain YAML scalar cannot hold ": ": quote such a value.
      if (!value.startsWith('"')) expect(value, `${key} is a plain scalar`).not.toContain(': ');
      return [key, value.replace(/^"(.*)"$/, '$1')];
    }),
  );
}

const agent = (name: string) => readFileSync(join(PLUGIN, 'agents', `${name}.md`), 'utf8');
const skill = readFileSync(join(PLUGIN, 'skills/direct/SKILL.md'), 'utf8');

describe('the studio plugin (FND §8)', () => {
  test('manifest and marketplace', () => {
    const manifest = JSON.parse(readFileSync(join(PLUGIN, '.claude-plugin/plugin.json'), 'utf8'));
    expect(manifest.name).toBe('studio');
    const market = JSON.parse(readFileSync(join(ROOT, '.claude-plugin/marketplace.json'), 'utf8'));
    expect(market.plugins).toEqual([
      expect.objectContaining({ name: 'studio', source: './plugin' }),
    ]);
  });

  test('one agent per worker level and the visual critic, nothing else', () => {
    expect(readdirSync(join(PLUGIN, 'agents')).sort()).toEqual(
      [...WORKERS, 'visual-critic'].map((n) => `${n}.md`).sort(),
    );
  });

  test.each([...WORKERS, 'visual-critic'])('%s: front matter, at most 80 lines', (name) => {
    const text = agent(name);
    const fm = frontMatter(text);
    expect(fm.name).toBe(name);
    expect(fm.description?.length).toBeGreaterThan(20);
    expect(text.trimEnd().split('\n').length).toBeLessThanOrEqual(80);
  });

  test('workers have exactly the tools allowed by LIV §4 and the visual critic reads screenshots', () => {
    expect(frontMatter(agent('visual-critic')).tools).toBe('Read');
    for (const w of WORKERS) {
      const tools = (frontMatter(agent(w)).tools ?? '').split(/,\s*/);
      expect(tools.sort(), w).toEqual(
        [
          'Read',
          'Write',
          'Edit',
          'Glob',
          'Grep',
          'Bash',
          ...WORKER_TOOLS.map((tool) => `mcp__studio__${tool}`),
        ].sort(),
      );
    }
  });

  test('the art director skill names every worker and the critic', () => {
    expect(frontMatter(skill).name).toBe('direct');
    for (const n of [...WORKERS, 'visual-critic']) expect(skill).toContain(`studio:${n}`);
  });

  test('every studio command and flag the instructions use exists in the CLI', () => {
    // The help lists a command at two spaces of indent; its flags are on its own lines.
    const blocks = new Map<string, string>();
    let current = '';
    for (const line of HELP.split('\n')) {
      const m = /^ {2}([a-z]+)\b/.exec(line);
      if (m?.[1]) {
        current = m[1];
        blocks.set(current, `${blocks.get(current) ?? ''}${line}\n`);
      } else if (current) blocks.set(current, `${blocks.get(current)}${line}\n`);
    }
    expect([...blocks.keys()]).toEqual(
      expect.arrayContaining(['init', 'check', 'render', 'impact', 'ia']),
    );
    const files = [
      skill,
      ...[...WORKERS, 'visual-critic'].map(agent),
      readFileSync(join(PLUGIN, 'README.md'), 'utf8'),
    ];
    for (const text of files) {
      for (const m of text.matchAll(/`studio ([a-z]+)([^`]*)`/g)) {
        const help = blocks.get(m[1] ?? '');
        expect(help, m[0]).toBeDefined();
        for (const flag of m[2]?.match(/--[a-z]+/g) ?? [])
          expect(help, m[0]).toMatch(new RegExp(`${flag}(?![a-z-])`));
      }
    }
  });

  test('keeps the unattended allowlist narrow', () => {
    const readme = readFileSync(join(PLUGIN, 'README.md'), 'utf8');
    const rules = [
      ...(/--allowedTools([\s\S]*?)--max-turns/.exec(readme)?.[1] ?? '').matchAll(/"([^"]+)"/g),
    ].map((m) => m[1]);
    expect(rules).toContain('Bash(studio:*)');
    for (const r of rules) expect(r, r).not.toMatch(/^Bash\((git|cp|mkdir|ls|cat|sh|bash)(:|\))/);
    for (const r of rules.filter((x) => x?.startsWith('Bash(git ')))
      expect(r, r).toMatch(/^Bash\(git (add design|commit):\*\)$/);
  });
});
