import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { readSession, type Session, studioDirOf } from '@studio/server';
import { expect } from 'vitest';
import { BIN, cleanup, repo } from './bridge-support.js';

export const NOTES = fileURLToPath(new URL('../../core/fixtures/notes/design', import.meta.url));
const FAKE_CLAUDE = fileURLToPath(
  new URL('../../server/fixtures/fake-claude.mjs', import.meta.url),
);
export const spec = 'ORD.md';
// Two cold CLI processes and the stub's hello took about 25 s on a saturated runner.
const STUDIO_STARTUP_TIMEOUT_MS = 30_000;
const clients: Client[] = [];
const detached = new Set<string>();
const foreground: { child: ChildProcess; done: Promise<unknown> }[] = [];

export function git(root: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 5000,
  }).trim();
}

export function commit(root: string, message = 'initial'): void {
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', message);
}

export function project({ design = false, committed = true } = {}): string {
  const root = repo();
  rmSync(join(root, 'design'), { recursive: true, force: true });
  git(root, 'config', 'user.name', 'Studio Test');
  git(root, 'config', 'user.email', 'studio-test@example.invalid');
  writeFileSync(join(root, spec), "---\ncode: 'o-#r_d' # short code\n---\n# Orders\n");
  if (design) {
    cpSync(NOTES, join(root, 'design'), { recursive: true });
    writeFileSync(join(root, 'design', '.gitignore'), '/.studio/\n/.render/\n/.export/\n');
  }
  if (committed) commit(root);
  return root;
}

export function fakeClaude(root: string) {
  const dir = join(root, '.git', 'test-bin');
  mkdirSync(dir);
  const claude = join(dir, 'claude');
  cpSync(FAKE_CLAUDE, claude);
  chmodSync(claude, 0o755);
  detached.add(root);
  return {
    PATH: `${dir}${delimiter}${process.env.PATH ?? ''}`,
    CLAUDE_CONFIG_DIR: join(root, 'no-user-config'),
    FAKE_CLAUDE_CONTROL: join(root, '.git', 'fake-control.json'),
    FAKE_CLAUDE_LOG: join(root, 'design', '.studio', 'test-claude.jsonl'),
    FAKE_CLAUDE_PLUGINS: '[{"id":"studio@studio","enabled":true}]',
  };
}

export function startDetachedStudio(root: string): void {
  execFileSync(process.execPath, [BIN, 'up', '--detach'], {
    cwd: root,
    env: { ...process.env, ...fakeClaude(root) },
    timeout: STUDIO_STARTUP_TIMEOUT_MS,
  });
}

export async function waitForStudioSession(root: string): Promise<Session> {
  let session: Session | undefined;
  await expect
    .poll(
      () => {
        session = readSession(studioDirOf(root));
        return session;
      },
      { timeout: STUDIO_STARTUP_TIMEOUT_MS },
    )
    .toBeDefined();
  if (!session) throw new Error('The studio session was not published');
  return session;
}

export async function connectSdp(root: string, env?: Record<string, string>) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [BIN, 'mcp', '--sdp'],
    cwd: root,
    stderr: 'pipe',
    ...(env ? { env } : {}),
  });
  const client = new Client({ name: 'sdp-test', version: '0.0.0' });
  clients.push(client);
  await client.connect(transport);
  return client;
}

export async function expectCall(
  client: Client,
  name: string,
  args: Record<string, unknown>,
  expected: Record<string, unknown>,
) {
  const result = await client.callTool({ name, arguments: args });
  expect(result.isError).toBe('code' in expected ? true : undefined);
  const text = JSON.stringify(result.structuredContent);
  expect(result.content).toEqual([{ type: 'text', text }]);
  expect(result.structuredContent).toEqual(expected);
  return result.structuredContent as Record<string, unknown> | undefined;
}

export async function startWithoutAgent(root: string) {
  const child = spawn(process.execPath, [BIN, 'up', '--no-agent'], { cwd: root, stdio: 'ignore' });
  const done = new Promise((resolve) => {
    child.once('close', resolve);
  });
  foreground.push({ child, done });
  await expect.poll(() => readSession(studioDirOf(root)), { timeout: 5000 }).toBeDefined();
}

function stopDetached(root: string) {
  const session = readSession(studioDirOf(root));
  if (session?.mode !== 'detached') return;
  try {
    execFileSync(process.execPath, [BIN, 'down'], {
      cwd: root,
      stdio: 'pipe',
      timeout: 13_000,
    });
  } catch (error) {
    for (const group of [session.agentPgid, session.pgid]) {
      if (group !== undefined && group > 1) {
        try {
          process.kill(-group, 'SIGKILL');
        } catch (killError) {
          if ((killError as NodeJS.ErrnoException).code !== 'ESRCH') throw killError;
        }
      }
    }
    throw error;
  }
}

export async function cleanupSdp() {
  try {
    await Promise.all(clients.splice(0).map((client) => client.close()));
  } finally {
    try {
      for (const root of detached) stopDetached(root);
    } finally {
      detached.clear();
      for (const { child, done } of foreground.splice(0)) {
        child.kill('SIGTERM');
        const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
        try {
          await done;
        } finally {
          clearTimeout(timer);
        }
      }
      await cleanup();
    }
  }
}
