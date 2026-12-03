import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { callStudio, readSession, studioDirOf } from '@studio/server';
import { afterEach, expect, test } from 'vitest';
import {
  cleanupSdp,
  commit,
  connectSdp,
  expectCall,
  fakeClaude,
  git,
  project,
  spec,
  startDetachedStudio,
  startWithoutAgent,
  waitForStudioSession,
} from './sdp-test-support.js';

// Detached cleanup can spend up to 13 s in `studio down` after closing the MCP clients.
afterEach(cleanupSdp, 20_000);

const emptyStatus = {
  running: false,
  url: null,
  agent: 'none',
  awaiting: null,
  active: null,
  queued: null,
  iteration: null,
  last: null,
  findings: null,
  dirty: false,
  proposed: 0,
};
const opened = (feature: string) => ({
  url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/$/),
  feature,
  active: true,
  queuedBehind: null,
});

const sessionOf = (root: string) => readSession(studioDirOf(root));

function rejectHooks(root: string) {
  for (const name of ['pre-commit', 'reference-transaction']) {
    const file = join(root, '.git', 'hooks', name);
    writeFileSync(file, '#!/bin/sh\ntouch .git/hook-ran\nexit 1\n');
    chmodSync(file, 0o755);
  }
}

test('open initializes and commits design, starts a detached studio, and gives a token-free URL', async () => {
  const root = project();
  rejectHooks(root);
  const env = fakeClaude(root);
  mkdirSync(join(root, 'nested'));
  const client = await connectSdp(join(root, 'nested'), env);
  await client.listTools();
  const result = await expectCall(
    client,
    'open',
    { feature: 'orders', spec: join(root, spec) },
    {
      url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/$/),
      feature: 'orders',
      active: true,
      queuedBehind: null,
    },
  );
  expect(existsSync(join(root, 'design', 'pages', 'orders'))).toBe(true);
  expect(git(root, 'log', '-2', '--format=%s')).toBe('design: init\ninitial');
  expect(
    git(root, 'show', '--name-only', '--format=', 'HEAD')
      .split('\n')
      .every((file) => file.startsWith('design/')),
  ).toBe(true);
  expect(git(root, 'diff', '--cached', '--name-only')).toBe('');
  expect(git(root, 'status', '--porcelain')).toBe('');
  expect(existsSync(join(root, '.git', 'hook-ran'))).toBe(false);
  const log = join(studioDirOf(root), 'test-claude.jsonl');
  await expect
    .poll(() => readFileSync(log, 'utf8'))
    .toContain('"payload":{"feature":"orders","spec":"ORD.md","code":"ORD"}');
  await expect
    .poll(
      async () =>
        (await client.callTool({ name: 'status', arguments: { feature: 'orders' } }))
          .structuredContent,
    )
    .toMatchObject({
      awaiting: null,
      findings: { snapshot: git(root, 'rev-parse', 'HEAD:design') },
    });
  await expectCall(
    client,
    'status',
    { feature: 'orders' },
    {
      ...emptyStatus,
      running: true,
      url: result?.url,
      agent: 'running',
      active: 'orders',
      stage: 'ia',
      findings: {
        errors: 0,
        warnings: 0,
        snapshot: git(root, 'rev-parse', 'HEAD:design'),
        outdated: false,
      },
      pages: 0,
      states: 0,
    },
  );
  const pid = readSession(studioDirOf(root))?.pid;
  writeFileSync(join(root, 'nested', 'plan.md'), '# A spec without front matter');
  await expectCall(
    client,
    'open',
    { feature: 'planning', spec: 'plan.md' },
    {
      url: result?.url,
      feature: 'planning',
      active: true,
      queuedBehind: null,
    },
  );
  await expect
    .poll(() => readFileSync(log, 'utf8'))
    .toContain('"payload":{"feature":"planning","spec":"nested/plan.md","code":"PLAN"}');
  expect(readSession(studioDirOf(root))?.pid).toBe(pid);
  expect(existsSync(join(root, 'design', 'pages', 'planning'))).toBe(true);
});

test('open commits only missing ignore lines when starting a studio on a detached HEAD', async () => {
  const root = project({ design: true });
  const ignore = join(root, 'design', '.gitignore');
  const incompleteIgnore = '/.studio/\n/committed-cache-\xe9/';
  writeFileSync(ignore, incompleteIgnore, 'latin1');
  commit(root, 'incomplete ignore');
  const branch = git(root, 'branch', '--show-current');
  const base = git(root, 'rev-parse', 'HEAD');
  git(root, 'checkout', '--detach', '-q');
  rejectHooks(root);
  writeFileSync(join(root, 'unrelated.txt'), 'staged\n');
  git(root, 'add', 'unrelated.txt');
  const index = git(root, 'ls-files', '--stage');
  const client = await connectSdp(root, fakeClaude(root));
  await expectCall(client, 'open', { feature: 'orders', spec }, opened('orders'));
  expect(git(root, 'show', '--name-only', '--format=%s', 'HEAD')).toBe(
    'design: ignore studio files\n\ndesign/.gitignore',
  );
  expect(readFileSync(ignore, 'latin1')).toBe(`${incompleteIgnore}\n/.render/\n/.export/\n`);
  expect(git(root, 'rev-parse', 'HEAD:design/.gitignore')).toBe(
    git(root, 'hash-object', '--no-filters', 'design/.gitignore'),
  );
  expect(git(root, 'rev-parse', branch)).toBe(base);
  expect(git(root, 'ls-files', '--stage')).toBe(index);
  expect(git(root, 'diff', 'HEAD', '--', 'design/')).toBe('');
  expect(existsSync(join(root, '.git', 'hook-ran'))).toBe(false);
});

test('open keeps uncommitted ignore rules out of the studio ignore commit', async () => {
  const root = project({ design: true });
  const path = 'design/.gitignore';
  const ignore = join(root, path);
  const incompleteIgnore = '/.studio/\n/.render/\n';
  writeFileSync(ignore, incompleteIgnore);
  commit(root, 'incomplete ignore');
  const index = join(root, '.git', 'index');
  const originalIndex = readFileSync(index);
  writeFileSync(ignore, `${incompleteIgnore}/owner-draft/\n`);

  const client = await connectSdp(root, fakeClaude(root));
  await expectCall(client, 'open', { feature: 'orders', spec }, opened('orders'));

  expect(git(root, 'show', '--name-only', '--format=%s', 'HEAD')).toBe(
    'design: ignore studio files\n\ndesign/.gitignore',
  );
  expect(git(root, 'show', `HEAD:${path}`)).toBe(`${incompleteIgnore}/.export/`);
  expect(readFileSync(ignore, 'utf8')).toBe(`${incompleteIgnore}/owner-draft/\n/.export/\n`);
  expect(readFileSync(index)).toEqual(originalIndex);
  expect(git(root, '--no-optional-locks', 'status', '--porcelain', '--', path)).toBe(`MM ${path}`);
  expect(git(root, 'diff', '--', path)).toContain('+/owner-draft/');
});

test('open creates a missing ignore file with the studio lines', async () => {
  const root = project({ design: true });
  const path = 'design/.gitignore';
  git(root, 'rm', path);
  commit(root, 'remove ignore file');
  const index = git(root, 'ls-files', '--stage');

  const client = await connectSdp(root, fakeClaude(root));
  await expectCall(client, 'open', { feature: 'orders', spec }, opened('orders'));

  const lines = '/.studio/\n/.render/\n/.export/\n';
  expect(git(root, 'show', '--name-only', '--format=%s', 'HEAD')).toBe(
    'design: ignore studio files\n\ndesign/.gitignore',
  );
  expect(git(root, 'show', `HEAD:${path}`)).toBe(lines.trimEnd());
  expect(readFileSync(join(root, path), 'utf8')).toBe(lines);
  expect(git(root, 'ls-files', '--stage')).toBe(index);
});

test('open refuses an ignore path that is not a regular file', async () => {
  const root = project({ design: true });
  const head = git(root, 'rev-parse', 'HEAD');
  const path = join(root, 'design', '.gitignore');
  renameSync(path, `${path}.backup`);
  mkdirSync(path);

  const client = await connectSdp(root);
  await expectCall(
    client,
    'open',
    { feature: 'orders', spec },
    {
      code: 'studio-failed',
      message: 'design/.gitignore is not a regular file',
    },
  );
  expect(git(root, 'rev-parse', 'HEAD')).toBe(head);
});

test('open commits ignore lines added by studio up only when HEAD lacks them', async () => {
  const root = project({ design: true });
  const ignore = join(root, 'design', '.gitignore');
  writeFileSync(ignore, '/.studio/\n');
  commit(root, 'incomplete ignore');
  const index = git(root, 'ls-files', '--stage');
  startDetachedStudio(root);
  const ignoreLines = '/.studio/\n/.render/\n/.export/\n';
  expect(readFileSync(ignore, 'utf8')).toBe(ignoreLines);
  const designNotes = join(root, 'design', 'DESIGN.md');
  const updatedNotes = `${readFileSync(designNotes, 'utf8')}\nPending design note.\n`;
  writeFileSync(designNotes, updatedNotes);
  const draft = join(root, 'design', 'draft.txt');
  writeFileSync(draft, 'untracked draft\n');

  const client = await connectSdp(root);
  await expectCall(client, 'open', { feature: 'orders', spec }, opened('orders'));
  expect(git(root, 'show', '--name-only', '--format=%s', 'HEAD')).toBe(
    'design: ignore studio files\n\ndesign/.gitignore',
  );
  expect(git(root, 'show', 'HEAD:design/.gitignore')).toBe(ignoreLines.trimEnd());
  expect(git(root, 'ls-files', '--stage')).toBe(index);
  expect(readFileSync(designNotes, 'utf8')).toBe(updatedNotes);
  expect(readFileSync(draft, 'utf8')).toBe('untracked draft\n');

  const head = git(root, 'rev-parse', 'HEAD');
  writeFileSync(ignore, '/.studio/\n');
  await expectCall(client, 'open', { feature: 'orders', spec }, opened('orders'));
  expect(git(root, 'rev-parse', 'HEAD')).toBe(head);
  expect(readFileSync(ignore, 'utf8')).toBe('/.studio/\n');
});

test('open queues a feature without committing missing ignore lines during review', async () => {
  const root = project({ design: true });
  const ignore = join(root, 'design', '.gitignore');
  const incompleteIgnore = '/.studio/\n';
  writeFileSync(ignore, incompleteIgnore);
  commit(root, 'incomplete ignore');
  const head = git(root, 'rev-parse', 'HEAD');
  startDetachedStudio(root);
  const session = sessionOf(root);
  if (!session) throw new Error('The studio session disappeared');
  const client = await connectSdp(root);
  const status = async () =>
    (await client.callTool({ name: 'status', arguments: { feature: 'notes' } })).structuredContent;
  expect(await status()).toMatchObject({ agent: 'running' });
  const post = (path: string, body: unknown) =>
    callStudio(session, path, body, AbortSignal.timeout(5000));
  expect(await post('/sdp/open', { feature: 'notes', spec, code: 'ORD' })).toEqual({
    ok: true,
    value: { active: true, queuedBehind: null },
  });

  // Plan needs a clean baseline. Review the same working file studio up wrote.
  const ignoreLines = readFileSync(ignore, 'utf8');
  expect(ignoreLines).toBe('/.studio/\n/.render/\n/.export/\n');
  writeFileSync(ignore, incompleteIgnore);
  const plan = await post('/agent/plan', {
    level: 'page',
    targets: ['notes-list'],
    reason: 'Review notes',
  });
  expect(plan).toMatchObject({ ok: true, value: { iteration: expect.any(Number) } });
  if (!plan.ok) throw new Error(plan.error.message);
  const { iteration } = plan.value as { iteration: number };
  writeFileSync(ignore, ignoreLines);
  expect(await post('/agent/ready', { iteration, summary: 'Review notes' })).toEqual({
    ok: true,
    value: {},
  });
  expect(await status()).toMatchObject({ iteration: { id: iteration, state: 'ready' } });

  await expectCall(
    client,
    'open',
    { feature: 'orders', spec },
    {
      url: `http://127.0.0.1:${session.port}/`,
      feature: 'orders',
      active: false,
      queuedBehind: iteration,
    },
  );
  expect(git(root, 'rev-parse', 'HEAD')).toBe(head);
  expect(readFileSync(ignore, 'utf8')).toBe(ignoreLines);
});

test('open repairs the product ignore file with GIT_DIR pointing to another repository', async () => {
  const other = project({ design: true });
  const otherHead = git(other, 'rev-parse', 'HEAD');
  const root = project({ design: true });
  writeFileSync(join(root, 'design', '.gitignore'), '/.studio/\n');
  commit(root, 'incomplete ignore');
  startDetachedStudio(root);

  const client = await connectSdp(root, { GIT_DIR: join(other, '.git') });
  await expectCall(client, 'open', { feature: 'orders', spec }, opened('orders'));
  expect(git(root, 'show', '--name-only', '--format=%s', 'HEAD')).toBe(
    'design: ignore studio files\n\ndesign/.gitignore',
  );
  expect(git(root, 'show', 'HEAD:design/.gitignore')).toBe('/.studio/\n/.render/\n/.export/');
  expect(git(other, 'rev-parse', 'HEAD')).toBe(otherHead);
});

test('open refuses a live no-agent studio and leaves a trimmed ignore file alone', async () => {
  const root = project({ design: true });
  const base = git(root, 'rev-parse', 'HEAD');
  const ignore = join(root, 'design', '.gitignore');
  await startWithoutAgent(root);
  writeFileSync(ignore, '/.studio/\n');
  const client = await connectSdp(root);
  await expectCall(
    client,
    'open',
    { feature: 'orders', spec },
    {
      code: 'studio-failed',
      message: 'studio runs without an art director: stop it and call open again',
    },
  );
  expect(git(root, 'rev-parse', 'HEAD')).toBe(base);
  expect(readFileSync(ignore, 'utf8')).toBe('/.studio/\n');
  expect(existsSync(join(root, 'design', 'pages', 'orders'))).toBe(false);
  const session = readSession(studioDirOf(root));
  expect(session).toBeDefined();
  const result = await client.callTool({ name: 'status', arguments: { feature: 'notes' } });
  expect(result.structuredContent).toMatchObject({
    running: true,
    agent: 'none',
    url: `http://127.0.0.1:${session?.port}/`,
  });
});

test('open returns schema findings for a malformed page while a studio is running', async () => {
  const root = project({ design: true });
  startDetachedStudio(root);
  const file = 'design/pages/notes/notes-list.json';
  const head = git(root, 'rev-parse', 'HEAD');
  const client = await connectSdp(root);
  writeFileSync(join(root, file), '{');
  await expectCall(
    client,
    'open',
    { feature: 'orders', spec },
    {
      code: 'invalid-model',
      message: 'the design model has schema errors',
      findings: [expect.objectContaining({ check: 'schema', file, severity: 'error' })],
    },
  );
  expect(git(root, 'rev-parse', 'HEAD')).toBe(head);
  expect(git(root, 'status', '--porcelain')).toBe(`M ${file}`);
  expect(existsSync(join(root, 'design', 'pages', 'orders'))).toBe(false);
  expect(existsSync(join(studioDirOf(root), 'state.json'))).toBe(false);
});

test('open waits for a live starting studio to receive hello', async () => {
  const root = project({ design: true });
  const env = fakeClaude(root);
  writeFileSync(env.FAKE_CLAUDE_CONTROL, '{"holdHello":true}');
  const [starter, client] = await Promise.all([connectSdp(root, env), connectSdp(root, env)]);
  const first = expectCall(starter, 'open', { feature: 'notes', spec }, opened('notes'));
  // Keep the rejection observed while the test waits for the session file.
  void first.catch(() => undefined);
  try {
    await waitForStudioSession(root);
    const opening = expectCall(client, 'open', { feature: 'orders', spec }, opened('orders'));
    try {
      expect(await Promise.race([opening.then(() => 'finished'), delay(750, 'waiting')])).toBe(
        'waiting',
      );
    } finally {
      writeFileSync(env.FAKE_CLAUDE_CONTROL, '{}');
    }
    await opening;
  } finally {
    writeFileSync(env.FAKE_CLAUDE_CONTROL, '{}');
    await first;
  }
});

test('concurrent opens on a fresh repository share one design init commit', async () => {
  const root = project();
  const env = fakeClaude(root);
  const marker = (name: string) => join(root, '.git', name);
  // Hold the first client at update-ref, with design/ on disk and still absent from HEAD.
  // Without a lock, let the first update the ref before the second tries its own update.
  writeFileSync(
    marker('test-bin/git'),
    `#!/bin/sh
export PATH="\${PATH#*:}"
case "$TEST_OPEN_CLIENT $*" in
  'first '*update-ref*)
    touch .git/init-pending
    while [ ! -f .git/init-release ]; do sleep 0.02; done
    git "$@" || exit $?
    touch .git/init-updated
    ;;
  'second '*update-ref*)
    touch .git/init-release
    while [ ! -f .git/init-updated ]; do sleep 0.02; done
    exec git "$@"
    ;;
  *) exec git "$@" ;;
esac
`,
    { mode: 0o755 },
  );
  // Release the first client only once the second has tried to take the live lock.
  writeFileSync(
    marker('observe-init-lock.cjs'),
    `const fs = require('node:fs');
const { join } = require('node:path');
const { syncBuiltinESMExports } = require('node:module');
const openSync = fs.openSync;
fs.openSync = (path, flags, mode) => {
  try {
    return openSync(path, flags, mode);
  } catch (error) {
    if (error.code === 'EEXIST' && path === join(__dirname, 'studio-sdp-open.lock')) {
      fs.writeFileSync(join(__dirname, 'init-contended'), '');
      fs.writeFileSync(join(__dirname, 'init-release'), '');
    }
    throw error;
  }
};
syncBuiltinESMExports();
`,
  );
  const [first, second] = await Promise.all([
    connectSdp(root, { ...env, TEST_OPEN_CLIENT: 'first' }),
    connectSdp(root, {
      ...env,
      TEST_OPEN_CLIENT: 'second',
      NODE_OPTIONS: '--require ./.git/observe-init-lock.cjs',
    }),
  ]);
  const request = { name: 'open', arguments: { feature: 'orders', spec } };
  const opening = first.callTool(request);
  void opening.catch(() => undefined);
  try {
    await expect.poll(() => existsSync(marker('init-pending')), { timeout: 10_000 }).toBe(true);
    const results = await Promise.all([opening, second.callTool(request)]);
    expect(results.map((result) => result.structuredContent)).toEqual([
      opened('orders'),
      opened('orders'),
    ]);
    expect(git(root, 'log', '--format=%s')).toBe('design: init\ninitial');
    expect(existsSync(marker('init-contended'))).toBe(true);
  } finally {
    writeFileSync(marker('init-release'), '');
    await opening;
  }
});

test('open reports a git failure during init and releases the preparation lock', async () => {
  const root = project();
  const env = fakeClaude(root);
  writeFileSync(
    join(root, '.git', 'test-bin', 'git'),
    `#!/bin/sh
export PATH="\${PATH#*:}"
case "$*" in
  *' update-ref '*) echo 'test ref update failure' >&2; exit 1 ;;
  *) exec git "$@" ;;
esac
`,
    { mode: 0o755 },
  );
  const client = await connectSdp(root, env);
  await expectCall(
    client,
    'open',
    { feature: 'orders', spec },
    { code: 'studio-failed', message: 'git update-ref: test ref update failure' },
  );
  expect(git(root, 'log', '--format=%s')).toBe('initial');
  expect(existsSync(join(root, '.git', 'studio-sdp-open.lock'))).toBe(false);
});

test('concurrent opens from two MCP clients succeed through one detached studio', async () => {
  const root = project({ design: true });
  const env = fakeClaude(root);
  const claude = join(root, '.git', 'test-bin', 'claude');
  renameSync(claude, `${claude}-real`);
  // Hold both processes in runUp preflight until they have each discovered no live studio.
  writeFileSync(
    claude,
    `#!/bin/sh
if [ "$1" = plugin ]; then
  printf '.\\n' >> .git/preflights
  while [ "$(wc -l < .git/preflights)" -lt 2 ]; do sleep 0.02; done
fi
exec "$0-real" "$@"
`,
    { mode: 0o755 },
  );
  const [first, second] = await Promise.all([connectSdp(root, env), connectSdp(root, env)]);
  const results = await Promise.all(
    [first, second].map((client) =>
      expectCall(client, 'open', { feature: 'orders', spec }, opened('orders')),
    ),
  );
  expect(results[0]).toEqual(results[1]);
  const session = sessionOf(root);
  expect(session?.mode).toBe('detached');
  expect(readFileSync(join(studioDirOf(root), 'lock'), 'utf8').trim()).toBe(String(session?.pid));
  expect(readFileSync(env.FAKE_CLAUDE_LOG, 'utf8').match(/"type":"start"/g)).toHaveLength(1);
  const journal = join(studioDirOf(root), 'events.jsonl');
  expect(readFileSync(journal, 'utf8').match(/"kind":"open"/g)).toHaveLength(1);
});
