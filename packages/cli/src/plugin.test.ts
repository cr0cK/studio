import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { HELP } from './index.js';
import { createSdpMcp } from './sdp-mcp.js';
import { errorSchema } from './sdp-schemas.js';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const PLUGIN = join(ROOT, 'plugin');
const WORKERS = ['tokens', 'entities', 'kit', 'layout', 'page'] as const;
const WORKER_TOOLS = ['activity', 'render', 'check', 'impact', 'entities', 'archetypes'];

const referenceExample = z.object({
  from: z.record(z.string(), z.unknown()),
  item: z.strictObject({
    title: z.string().trim().min(1).max(300),
    app: z.string().max(200),
    platform: z.string().optional(),
    imageUrl: z.url().max(4096).optional(),
    sourceUrl: z.url({ protocol: /^https$/ }).max(4096),
  }),
});

function isDeepSubset(excerpt: unknown, recorded: unknown): boolean {
  if (Array.isArray(excerpt)) {
    return (
      Array.isArray(recorded) &&
      excerpt.length <= recorded.length &&
      excerpt.every((value, i) => isDeepSubset(value, recorded[i]))
    );
  }
  if (excerpt === null || typeof excerpt !== 'object') return excerpt === recorded;
  if (recorded === null || typeof recorded !== 'object' || Array.isArray(recorded)) return false;
  const fields = recorded as Record<string, unknown>;
  return Object.entries(excerpt).every(
    ([key, value]) => Object.hasOwn(fields, key) && isDeepSubset(value, fields[key]),
  );
}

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

  test.each(WORKERS)('%s: only findings in assigned files affect DONE', (name) => {
    const checks = {
      tokens: ['`studio check --json`', '`studio impact <token path>`'],
      entities: ['`studio check --json`', '`studio impact <entity>`'],
      kit: ['`studio check <pages from studio impact <Name>> --json`'],
      layout: ['`studio check --json`'],
      page: ['`studio check <page id> --json`'],
    };
    const prompt = agent(name);
    const loop = (prompt.split(/^## Loop$/m)[1] ?? '').replace(/\s+/g, ' ');
    for (const command of checks[name]) expect(loop).toContain(command);
    expect(frontMatter(prompt).description).toContain('its assigned files');
    expect(loop).toContain("Use each finding's `file` and any `pointer` or `line` to locate it.");
    expect(loop).toContain(
      'Judge only findings in the files the art director authorized in your brief.',
    );
    expect(loop).toContain('On exit code 2, return `FAILED`');
    expect(loop).toContain(
      'return `DONE` when there are no in-scope errors, even if the check exits 1 because of other files',
    );
    expect(loop).toContain(
      'After 5 rounds with errors in scope, return `FAILED` with the remaining in-scope findings',
    );
    expect(loop).toContain('the in-scope error count');
  });

  test('the art director checks once after the whole batch returns and routes findings by file', () => {
    const dispatch = (skill.split(/^## Dispatching workers$/m)[1]?.split(/^## /m)[0] ?? '').replace(
      /\s+/g,
      ' ',
    );
    expect(dispatch).toContain(
      'After every worker in the batch has returned, run one shared `studio check --json`.',
    );
    expect(dispatch.match(/`studio check --json`/g)).toHaveLength(1);
    expect(dispatch).toContain('including checks skipped while a file was incomplete');
    expect(dispatch).toContain('Send each finding to the worker allowed to edit its `file`.');
    expect(dispatch).toContain("finding's `component` or `studio impact <target>`");
    expect(dispatch).toContain(
      'Dispatch the worker who owns the file that needs the fix. In its brief, name the change needed in its own file and include the cross-file finding as context. Verify the fix in the next shared check.',
    );
    expect(dispatch).toContain(
      'Run the retries only once every item of the batch has had its first run, in waves of 3 as well; treat them as a new batch and run the shared check after they all return.',
    );
    expect(dispatch).toContain(
      'Send a worker that failed or has errors to fix back once with its findings.',
    );
    expect(dispatch).toContain(
      'After a second failure, stop the step and report the findings to the owner.',
    );
    expect(dispatch).toContain('If the shared check exits 2, stop and report what it printed.');
  });

  test('the art director runs at most 3 subagents at once, in waves, whatever their kind', () => {
    const dispatch = (skill.split(/^## Dispatching workers$/m)[1]?.split(/^## /m)[0] ?? '').replace(
      /\s+/g,
      ' ',
    );
    expect(dispatch).toContain(
      'Independent items run in parallel, in waves: at most 3 agents at once, workers and `visual-critic` calls counted together.',
    );
    expect(dispatch).toContain(
      "Send each wave's `Agent` calls (up to 3) in one message, and the next wave once the previous one has returned.",
    );
    expect(dispatch).toContain(
      'This cap holds wherever a step below says "in parallel" or "one per", and wherever a brief asks for calls in parallel.',
    );
    expect(dispatch).not.toContain('at most 3 page workers');
  });

  test('the visual critic receives screenshot paths it can read from outside the product', () => {
    const tools = (skill.split(/^## Your tools$/m)[1]?.split(/^## /m)[0] ?? '').replace(
      /\s+/g,
      ' ',
    );
    expect(tools).toContain(
      'For every `studio:visual-critic` call, pass absolute paths for all rendered and input screenshots.',
    );
    expect(tools).toContain(
      'Resolve product-relative paths against the directory containing `design/`.',
    );
    expect(tools).toContain(
      "Resolve relative image links in a contact sheet against the sheet's directory.",
    );
    expect(tools).toContain('Include the relevant intent from `design/DESIGN.md` in the prompt.');
    expect(agent('visual-critic').replace(/\s+/g, ' ')).toContain(
      'Use each supplied absolute screenshot path as-is with `Read`',
    );
  });

  test('the art director includes the pattern file in every component item', () => {
    expect(skill.replace(/\s+/g, ' ')).toContain(
      'An item is a component (contract, implementation, stylesheet, and pattern file)',
    );
  });

  test('the kit worker owns and maintains the component pattern file', () => {
    const kit = agent('kit').replace(/\s+/g, ' ');
    expect(kit).toContain(
      'You own `design/kit/<Name>.json`, `design/kit/web/<Name>.tsx`, `design/kit/web/<Name>.css`, and `design/patterns/<kebab-name>.md`',
    );
    expect(kit).toContain(
      'Create the pattern file for a new component. Update its usage guideline and front matter when your changes make them stale, such as when you change the contract.',
    );
  });

  test('the art director skill description acknowledges its DESIGN.md edits', () => {
    expect(frontMatter(skill).description).toMatch(/^(?!.*never edits design\/).*DESIGN\.md/);
  });

  test('the art director skill describes detached event handling without using the inbox', () => {
    const section = skill.split(/^## A detached studio$/m)[1]?.split(/^## /m)[0] ?? '';
    expect(section).not.toBe('');
    for (const name of ['"detached"', '`resume`', '`reply`', '`ask`', '`ack(id)`']) {
      expect(section).toContain(name);
    }
    const inboxProhibition = 'Never run `studio inbox`.';
    expect(section).toContain(inboxProhibition);
    expect(section.replace(inboxProhibition, '')).not.toMatch(/\bstudio inbox\b/);
  });

  test('the open event explains feature checkpoints, staging and translation from the spec', () => {
    const section = (skill.split(/^### The `open` event$/m)[1]?.split(/^### /m)[0] ?? '').replace(
      /\s+/g,
      ' ',
    );
    for (const rule of [
      'payload `{ feature, spec, code }`',
      'read the spec file',
      'with the owner present in the studio page',
      'each screen named in the spec a page in `design/pages/<feature>/`',
      "Add a state whenever the spec's rules call for one",
      'Start new state ids with `<code>-` and keep existing ids',
      'routes, navigation, conditions and responsive behavior into pages, states, actions and adaptations',
      'Never copy visual values written in the spec (sizes, colors, fonts) into the model',
      'visual rules left to design/',
      'Always hold an IA checkpoint',
      'Direction checkpoint while `stage` is `ia` or `direction`',
      'Kit and Layout steps while `stage` is before `pages`',
      'iterations the owner accepts or refuses',
      'If `stage` is already `pages`, keep it there',
      'Write only its checkpoint artifact under the ignored `design/.render/` directory',
      'Write the pages at full detail only after the owner accepts the proposal',
    ]) {
      expect(section).toContain(rule);
    }
  });

  test('the art director skill names the Mobbin tools and studio references protocol', () => {
    for (const name of [
      '`mcp__mobbin__search_screens`',
      '`mcp__mobbin__search_flows`',
      '`mcp__mobbin__search_sections`',
      '`references(query, items)`',
      '`references-ready`',
      '`reference`',
      'No references found for',
    ]) {
      expect(skill).toContain(name);
    }
  });

  test('all three Mobbin examples use recorded payloads and valid references items', () => {
    const kinds = ['screens', 'flows', 'sections'] as const;
    const examples = Array.from(skill.matchAll(/^ {2}```json\n([\s\S]*?)^ {2}```$/gm), (match) =>
      referenceExample.parse(JSON.parse(match[1] ?? '')),
    );
    expect(examples).toHaveLength(kinds.length);
    for (const [index, kind] of kinds.entries()) {
      const fixture = JSON.parse(
        readFileSync(join(ROOT, 'packages/server/fixtures/mobbin', `search_${kind}.json`), 'utf8'),
      ) as Record<typeof kind, unknown[]>;
      const example = examples[index];
      expect(example?.from, kind).not.toEqual({});
      expect(
        fixture[kind].some((entry) => isDeepSubset(example?.from, entry)),
        kind,
      ).toBe(true);
    }
  });

  test('the settings a brownfield brief states have a writer (FND §7)', () => {
    // minTarget and viewports go through the art director, fonts through the tokens worker.
    const tools = /## Your tools([\s\S]*?)\n## /.exec(skill)?.[1] ?? '';
    expect(tools).toMatch(
      /design\/studio\.json`: its `stage`, and its settings `minTarget` and `viewports`/,
    );
    expect(skill).toMatch(/apply the settings the brief states to `design\/studio.json`/);
    expect(agent('tokens')).toMatch(
      /you own `design\/fonts\/`[\s\S]*`studio font-install <source>`/,
    );
  });

  test('direction candidates are rendered at stage direction, so the sample is checked (FND §4.4)', () => {
    const step = /^2\. \*\*Direction\*\*([\s\S]*?)^3\. /m.exec(skill)?.[1] ?? '';
    const staged = step.search(/Set `stage` to\s+`direction` now/);
    expect(staged).toBeGreaterThan(-1);
    expect(staged).toBeLessThan(step.indexOf('studio render --all'));
    expect(step).toMatch(/`studio check` clean at it/);
  });

  test('direction token snapshots keep references to candidate-specific fonts', () => {
    const step = /^2\. \*\*Direction\*\*([\s\S]*?)^3\. /m.exec(skill)?.[1] ?? '';
    expect(step).toContain('`design/fonts/direction-<n>/`');
    expect(step).toMatch(
      /`design\/\.render\/direction-<n>\/tokens\/` \(Read each file, Write it there/,
    );
    expect(step).toMatch(/only token files need to be restored/);
    expect(step).not.toMatch(/`(?:cp|mkdir)\s/);
    const tokens = agent('tokens');
    expect(tokens).toContain('`studio font-install <source> --direction <n>`');
    expect(tokens).not.toMatch(/`(?:cp|mkdir)\s/);
    expect(tokens).toMatch(/Map each weight in `fontFiles` to `direction-<n>\/<file>`/);
    for (const text of [step, tokens]) {
      expect(text).not.toMatch(/\brm\b|\bcp\s+design\/\.render\b/);
    }
  });

  test('struck decisions keep their tags inside the ~~, and DESIGN.md edits are rechecked', () => {
    expect(skill).toMatch(/strikes the whole old bullet, tags\s+included, with `~~`/);
    expect(skill).toMatch(/Run `studio check` again after each edit of `DESIGN.md`/);
  });

  test('the standalone final report requires a fresh whole-model check after the last edit', () => {
    const section = (skill.split(/^## Final report$/m)[1]?.split(/^## /m)[0] ?? '').replace(
      /\s+/g,
      ' ',
    );
    expect(section).toContain(
      'after all edits (including the last edit to `design/DESIGN.md`) and any commits, run `studio check --json` from the repository root as the last command before the final report',
    );
    expect(section).toContain('Report the model clean only if this check exits 0');
    expect(section).toContain(
      'If it exits 1, fix the errors within the edit and worker retry limits above and repeat this step, or report `FAILED` with the findings',
    );
    expect(section).toContain('If it exits 2 or cannot run, report `FAILED`');
  });

  // The help lists each usage form at two spaces of indent, then its wrapped flags and its
  // description below: `render <page>` and `render --all` are two forms with their own flags.
  // A form's flags are its synopsis: its first column and the bracketed lines that wrap it.
  const flagsOf = (text: string) => text.match(/(?<![^\s['"])--[\w-]+/g) ?? [];
  const forms: { name: string; flags: string[] }[] = [];
  for (const line of HELP.split('\n')) {
    const m = /^ {2}([a-z]+(?:-[a-z]+)*)(?![a-z-])/.exec(line);
    if (m?.[1]) forms.push({ name: m[1], flags: flagsOf(line.split(/ {3,}/)[0] ?? '') });
    else if (/^ +\[/.test(line))
      forms.at(-1)?.flags.push(...flagsOf(line.trimStart().split(/ {3,}/)[0] ?? ''));
  }
  // A `studio …` mention runs if one form of its command has every flag it passes.
  const runs = (mention: string) => {
    const m = /^studio (--?[a-z]+|[a-z]+(?:-[a-z]+)*)(?![\w-])([\s\S]*)$/.exec(mention);
    if (!m?.[1]) return false;
    if (m[1] === '--help' || m[1] === 'help') return m[2]?.trim() === '';
    const flags = flagsOf(m[2] ?? '');
    return forms.some((form) => form.name === m[1] && flags.every((f) => form.flags.includes(f)));
  };

  test('tells the usage forms of a command apart', () => {
    expect(forms.filter((form) => form.name === 'render')).toHaveLength(2);
    expect(runs('studio render home --viewport 768')).toBe(true);
    expect(runs('studio render --all --out design/.render/x')).toBe(true);
    expect(runs('studio render --all --viewport 768')).toBe(false);
    expect(runs('studio render home --out design/.render/a--b')).toBe(true);
    expect(runs('studio compare b s --max-diff 1')).toBe(true);
    expect(runs('studio check --json2')).toBe(false);
    expect(runs('studio check-typo --json')).toBe(false);
    expect(runs('studio check_typo --json')).toBe(false);
    expect(runs('studio check --json_extra')).toBe(false);
    expect(runs("studio render '--all' --viewport 768")).toBe(false);
    // `init` names `--extract` in its description too: only its synopsis counts.
    expect(forms.find((form) => form.name === 'init')?.flags).toEqual(['--extract']);
    expect(runs('studio --help')).toBe(true);
    expect(runs('studio --version')).toBe(false);
    expect(runs('studio deploy')).toBe(false);
  });

  test('every studio command and flag the instructions use exists in the CLI', () => {
    expect(forms.map((form) => form.name)).toEqual(
      expect.arrayContaining(['init', 'check', 'render', 'impact', 'ia']),
    );
    const files = [
      skill,
      ...[...WORKERS, 'visual-critic'].map(agent),
      readFileSync(join(PLUGIN, 'README.md'), 'utf8'),
    ];
    for (const text of files) {
      for (const m of text.matchAll(/`(studio (?:--?)?[a-z][^`]*)`/g)) {
        expect(runs(m[1] ?? ''), m[0]).toBe(true);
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

test('the sdp contract lists every advertised tool and schema error code', async () => {
  const docs = readFileSync(join(ROOT, 'docs/sdp.md'), 'utf8');
  const server = createSdpMcp({ cwd: ROOT, stdout: () => {}, stderr: () => {} });
  const client = new Client({ name: 'sdp-docs-test', version: '0.0.0' });
  const [toServer, toClient] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(toClient);
    await client.connect(toServer);
    const { tools } = await client.listTools();
    for (const { name } of tools) expect(docs).toContain(`| \`${name}\` |`);
    for (const code of errorSchema.shape.code.options) expect(docs).toContain(`| \`${code}\` |`);
  } finally {
    await client.close();
    await server.close();
  }
});
