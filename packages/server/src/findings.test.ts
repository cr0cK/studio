import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Finding } from '@studio/core';
import { afterEach, expect, test } from 'vitest';
import { Findings, type FindingsSnapshot } from './findings.js';
import { cleanup, git, iterationRepo, start } from './test-support.js';

afterEach(cleanup);

const finding: Finding = {
  check: 'overflow',
  severity: 'error',
  file: 'design/keep.txt',
  message: 'Injected finding',
  page: 'notes-list',
  state: 'NOTES-LIST',
  width: 599,
  fixture: 'long',
  nodes: ['note'],
};

test('checks only after redraw, coalesces changes, publishes stale results, and skips a clean tree', async () => {
  const root = iterationRepo();
  const snapshots: FindingsSnapshot[] = [];
  const checks: ((result: Finding[]) => void)[] = [];
  const findings = new Findings(
    root,
    (signal) =>
      new Promise((resolve) => {
        checks.push(resolve);
        signal.addEventListener('abort', () => resolve([]), { once: true });
      }),
    () => snapshots.push(findings.snapshot()),
  );
  try {
    findings.redrawn(0);
    await expect
      .poll(() => findings.snapshot())
      .toMatchObject({
        snapshot: git(root, 'rev-parse', 'HEAD:design'),
        noChange: true,
        outdated: false,
        findings: [],
      });
    expect(checks).toHaveLength(0);

    const edit = (text: string) => {
      writeFileSync(join(root, 'design/keep.txt'), text);
      return findings.changed();
    };
    const first = edit('first');
    expect(findings.snapshot().outdated).toBe(true);
    expect(checks).toHaveLength(0);
    findings.redrawn(first);
    await expect.poll(() => checks.length).toBe(1);

    const second = edit('second');
    findings.redrawn(second);
    const third = edit('third');
    findings.redrawn(third);
    expect(checks).toHaveLength(1);
    checks[0]?.([finding]);
    await expect.poll(() => checks.length).toBe(2);
    const stale = snapshots.find(({ findings }) => findings.length > 0);
    expect(stale).toMatchObject({
      snapshot: expect.stringMatching(/^[0-9a-f]{40}$/),
      outdated: true,
      findings: [finding],
    });

    checks[1]?.([finding]);
    await expect.poll(() => findings.snapshot().outdated).toBe(false);
    expect(findings.snapshot().snapshot).not.toEqual(stale?.snapshot);

    // Advancing HEAD alone invalidates the last result, and the checked tree is now clean.
    git(root, 'add', 'design/keep.txt');
    git(root, 'commit', '-qm', 'third');
    await expect.poll(() => findings.snapshot().noChange, { timeout: 5000 }).toBe(true);
    expect(checks).toHaveLength(2);
    expect(findings.snapshot().snapshot).toBe(git(root, 'rev-parse', 'HEAD:design'));
  } finally {
    await findings.close();
  }
});

test('a change to HEAD during a check immediately marks the result outdated', async () => {
  const root = iterationRepo();
  const snapshots: FindingsSnapshot[] = [];
  let resolve: (value: Finding[]) => void = () => {};
  const promise = new Promise<Finding[]>((done) => {
    resolve = done;
  });
  let started = false;
  const findings = new Findings(
    root,
    () => {
      started = true;
      return promise;
    },
    () => snapshots.push(findings.snapshot()),
  );
  try {
    writeFileSync(join(root, 'design/keep.txt'), 'next');
    findings.redrawn(findings.changed());
    await expect.poll(() => started).toBe(true);
    git(root, 'add', 'design/keep.txt');
    git(root, 'commit', '-qm', 'next');
    resolve([finding]);
    await expect.poll(() => findings.snapshot().noChange).toBe(true);
    expect(snapshots.find(({ findings }) => findings.length > 0)).toMatchObject({
      outdated: true,
      findings: [finding],
    });
  } finally {
    resolve([]);
    await findings.close();
  }
});

test.each([
  ['exit', "console.error('check failed'); process.exit(2);", /check failed/],
  ['signal', "process.kill(process.pid, 'SIGKILL');", /killed by SIGKILL/],
  ['timeout', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);", /timed out/],
] as const)('publishes a check subprocess %s as a finding error', async (mode, script, error) => {
  const root = iterationRepo();
  const entry = join(root, 'entry.mjs');
  writeFileSync(entry, script);
  writeFileSync(join(root, 'design/keep.txt'), 'changed');
  const studio = await start(root, { entry, commandTimeoutMs: mode === 'timeout' ? 1000 : 5000 });
  await expect
    .poll(async () => (await studio.bridge.snapshot()).findings, { timeout: 8000 })
    .toMatchObject({
      snapshot: expect.stringMatching(/^[0-9a-f]{40}$/),
      outdated: false,
      error: expect.stringMatching(error),
    });
});

test('close kills and waits for the running check subprocess', async () => {
  const root = iterationRepo();
  const entry = join(root, 'entry.mjs');
  const marker = join(root, 'check.json');
  writeFileSync(
    entry,
    `
    import { writeFileSync } from 'node:fs';
    process.on('SIGTERM', () => {});
    writeFileSync('check.json', JSON.stringify({ pid: process.pid, args: process.argv.slice(2) }));
    setInterval(() => {}, 1000);
  `,
  );
  writeFileSync(join(root, 'design/keep.txt'), 'changed');
  const studio = await start(root, { entry });
  await expect.poll(() => existsSync(marker)).toBe(true);
  const { pid, args } = JSON.parse(readFileSync(marker, 'utf8'));
  expect(args).toEqual(['check', '--changed', '--quick', '--json']);
  expect(process.kill(pid, 0)).toBe(true);
  await studio.close();
  expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
});
