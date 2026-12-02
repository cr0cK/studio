import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readSession, studioDirOf } from '@studio/server';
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
  startWithoutAgent,
} from './sdp-test-support.js';

afterEach(cleanupSdp);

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

test('open commits only missing ignore lines on a detached HEAD and refuses a live no-agent studio', async () => {
  const root = project({ design: true });
  const ignore = join(root, 'design', '.gitignore');
  writeFileSync(ignore, '/.studio/\n');
  commit(root, 'incomplete ignore');
  const branch = git(root, 'branch', '--show-current');
  const base = git(root, 'rev-parse', 'HEAD');
  git(root, 'checkout', '--detach', '-q');
  rejectHooks(root);
  writeFileSync(join(root, 'unrelated.txt'), 'staged\n');
  git(root, 'add', 'unrelated.txt');
  await startWithoutAgent(root);
  // Up repairs ignore lines on startup. Recreate an older ignore file while it is running.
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
  expect(git(root, 'show', '--name-only', '--format=%s', 'HEAD')).toBe(
    'design: ignore studio files\n\ndesign/.gitignore',
  );
  expect(git(root, 'rev-parse', branch)).toBe(base);
  expect(git(root, 'diff', '--cached', '--name-only')).toBe('unrelated.txt');
  expect(git(root, 'status', '--porcelain', '--', 'design/')).toBe('');
  expect(existsSync(join(root, '.git', 'hook-ran'))).toBe(false);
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
