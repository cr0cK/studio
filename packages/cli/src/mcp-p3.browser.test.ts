import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  CallToolResultSchema,
  JSONRPCMessageSchema,
  LATEST_PROTOCOL_VERSION,
  type Progress,
} from '@modelcontextprotocol/sdk/types.js';
import { type ChatItem, readSession, type Session, studioDirOf } from '@studio/server';
import { afterEach, expect, test } from 'vitest';
import type { z } from 'zod';
import { BIN, cleanup } from './bridge-support.js';
import { createSdpMcp } from './sdp-mcp.js';
import {
  decisionsOutput,
  type ErrorCode,
  errorSchema,
  exportOutput,
  openOutput,
  statusOutput,
} from './sdp-schemas.js';
import { commit, git, project, spec } from './sdp-test-support.js';
import { addDemoFonts } from './test-support.js';

const FAKE_CLAUDE = fileURLToPath(
  new URL('../../server/fixtures/fake-claude-sdp.mjs', import.meta.url),
);
const SPEC = 'two-screens.md';
const HOME = { feature: 'home' };
const SETTINGS = { feature: 'settings' };
const clients: Client[] = [];
const studios = new Set<string>();

function stopStudio(root: string) {
  const session = readSession(studioDirOf(root));
  if (!session) return;
  try {
    execFileSync(process.execPath, [BIN, 'down'], { cwd: root, timeout: 13_000 });
  } catch (error) {
    for (const group of [session.agentPgid, session.pgid]) {
      if (group === undefined || group <= 1) continue;
      try {
        process.kill(-group, 'SIGKILL');
      } catch (killError) {
        if ((killError as NodeJS.ErrnoException).code !== 'ESRCH') throw killError;
      }
    }
    throw error;
  }
}

afterEach(async () => {
  try {
    await Promise.all(clients.splice(0).map((client) => client.close()));
  } finally {
    try {
      for (const root of studios) stopStudio(root);
    } finally {
      studios.clear();
      await cleanup();
    }
  }
});

const newClient = () => new Client({ name: 'studio-sdp-browser-test', version: '0.0.0' });

async function connect(root: string, env?: Record<string, string>) {
  const client = newClient();
  const errors: Error[] = [];
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [BIN, 'mcp', '--sdp'],
    cwd: root,
    env: { DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS ?? '/dev/null', ...env },
  });
  transport.onerror = (error) => errors.push(error);
  clients.push(client);
  await client.connect(transport);
  return { client, errors };
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown>,
  onprogress: ((progress: Progress) => void) | undefined = name === 'open' || name === 'export'
    ? () => {}
    : undefined,
) {
  const result = await client.callTool({ name, arguments: args }, CallToolResultSchema, {
    timeout: 300_000,
    resetTimeoutOnProgress: true,
    ...(onprogress ? { onprogress } : {}),
  });
  expect(result.content).toEqual([
    { type: 'text', text: JSON.stringify(result.structuredContent) },
  ]);
  return result;
}

async function success<T extends z.ZodType>(
  client: Client,
  name: string,
  args: Record<string, unknown>,
  schema: T,
  onprogress?: (progress: Progress) => void,
): Promise<z.output<T>> {
  const result = await call(client, name, args, onprogress);
  expect(result.isError, JSON.stringify(result.structuredContent)).toBeUndefined();
  return schema.parse(result.structuredContent);
}

async function refused(
  client: Client,
  name: string,
  args: Record<string, unknown>,
  code: ErrorCode,
) {
  const result = await call(client, name, args);
  expect(result.isError).toBe(true);
  const error = errorSchema.parse(result.structuredContent);
  expect(error.code, error.message).toBe(code);
  return error;
}

const status = (client: Client, args = HOME) => success(client, 'status', args, statusOutput);
const pollStatus = (client: Client, args = HOME) =>
  expect.poll(() => status(client, args), { timeout: 15_000 });

interface PageState {
  iteration: { id: number; state: string; snapshot: string } | null;
  chat: (ChatItem & { checkpoint?: { id: number; step: string; active: boolean } })[];
}

function owner(session: Session) {
  const origin = `http://127.0.0.1:${session.port}`;
  async function request(path: string, body?: unknown) {
    const response = await fetch(`${origin}/api/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        origin,
        cookie: `studio_${session.port}=${session.token}`,
        'content-type': 'application/json',
      },
      body: body === undefined ? null : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    const data = await response.json();
    expect(response.status, JSON.stringify(data)).toBe(200);
    return data;
  }
  return {
    post: request,
    state: async (): Promise<PageState> => request('state'),
    async accept(iteration: number) {
      const current = (await this.state()).iteration;
      expect(current).toMatchObject({ id: iteration, state: 'ready' });
      expect(await request('iteration/accept', { iteration, snapshot: current?.snapshot })).toEqual(
        { applied: true },
      );
    },
  };
}

function snapshotOutsideDesign(root: string) {
  const files: Record<string, { bytes: number; mtime: number }> = {};
  function visit(dir: string, prefix: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = prefix + entry.name;
      if (['.git', 'design', SPEC].includes(path)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) visit(full, `${path}/`);
      else {
        const { size, mtimeMs } = lstatSync(full);
        files[path] = { bytes: size, mtime: mtimeMs };
      }
    }
  }
  visit(root, '');
  return files;
}

function studioTempDirs() {
  return readdirSync(tmpdir(), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^studio-(index|export)-/.test(entry.name))
    .map((entry) => entry.name);
}

interface LogEntry {
  type: string;
  id?: number;
  kind?: string;
  payload?: { feature?: string; spec?: string; code?: string };
  body?: { id?: number };
}

async function openHome() {
  const root = project({ committed: false });
  rmSync(join(root, spec));
  writeFileSync(
    join(root, SPEC),
    '---\ncode: HOME\n---\n# Home\n\n' +
      '## Overview\nRoute / shows pinned notes. An empty list offers a new-note action.\n\n' +
      '## Detail\nRoute /detail opens from Overview. Back returns to Overview. ' +
      'On compact screens, stack the actions.\n',
  );
  writeFileSync(join(root, 'README.md'), '# Product\n');
  commit(root);

  const fakeBin = join(root, '.git', 'test-bin');
  const config = join(root, '.git', 'claude-config');
  const control = join(root, '.git', 'claude-control.json');
  const log = join(studioDirOf(root), 'sdp-test.jsonl');
  mkdirSync(fakeBin);
  mkdirSync(config);
  symlinkSync(FAKE_CLAUDE, join(fakeBin, 'claude'));
  writeFileSync(control, JSON.stringify({ build: 'demo' }));
  const before = snapshotOutsideDesign(root);
  expect(existsSync(join(root, 'design'))).toBe(false);

  studios.add(root);
  const { client, errors } = await connect(root, {
    PATH: `${fakeBin}${delimiter}${process.env.PATH ?? ''}`,
    CLAUDE_CONFIG_DIR: config,
    FAKE_CLAUDE_CONTROL: control,
    FAKE_CLAUDE_LOG: log,
    FAKE_CLAUDE_PLUGINS: '[{"id":"studio@studio","enabled":true}]',
  });
  const result = await success(client, 'open', { ...HOME, spec: SPEC }, openOutput);
  expect(result).toEqual({
    url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/$/),
    feature: 'home',
    active: true,
    queuedBehind: null,
  });
  expect(git(root, 'log', '--format=%s')).toBe('design: init\ninitial');
  const session = readSession(studioDirOf(root));
  if (!session) throw new Error('open did not leave a studio session');
  expect(session.mode).toBe('detached');
  const page = owner(session);

  await pollStatus(client).toMatchObject({
    running: true,
    agent: 'running',
    url: result.url,
    stage: 'ia',
    dirty: false,
    awaiting: 'owner',
    iteration: { state: 'ready', feature: 'home' },
  });
  const checkpoint = async () => {
    const state = await page.state();
    const card = state.chat.find((item) => item.checkpoint?.active)?.checkpoint;
    if (!card || !state.iteration) throw new Error('the active IA checkpoint is missing');
    expect(card.step).toBe('IA');
    expect(state.iteration.state).toBe('ready');
    return { card, iteration: state.iteration };
  };
  const events = (): LogEntry[] =>
    readFileSync(log, 'utf8')
      .trimEnd()
      .split('\n')
      .map((line) => JSON.parse(line));
  expect(events()).toContainEqual(
    expect.objectContaining({
      type: 'event',
      kind: 'open',
      payload: { ...HOME, spec: SPEC, code: 'HOME' },
    }),
  );
  const ia = await checkpoint();

  async function buildDemo() {
    expect(
      await page.post('checkpoint-answer', { checkpoint: ia.card.id, action: 'accept' }),
    ).toEqual({ applied: true });
    await pollStatus(client).toMatchObject({
      stage: 'pages',
      dirty: true,
      awaiting: 'owner',
      iteration: { state: 'ready', feature: 'home' },
    });
    const current = (await status(client)).iteration;
    if (!current) throw new Error('the demo iteration is missing');
    expect(current.id).not.toBe(ia.iteration.id);
    return current.id;
  }

  return { root, client, errors, result, page, checkpoint, events, before, control, ia, buildDemo };
}

function committedDemo() {
  const root = project({ design: true });
  addDemoFonts(join(root, 'design'));
  commit(root, 'fixture fonts');
  return root;
}

// The same stdio SDK client covers no-commit, invalid-model, unknown-feature, symlink
// invalid-path and an idle IA stage refusal in sdp-mcp.test.ts. Its stage assertion uses no
// iteration because busy takes precedence. sdp-open.test.ts covers the ignore-only commit and
// studio-failed for a running studio started with --no-agent.

test('opens, builds and accepts a feature, reads decisions, answers a question and exports HEAD', {
  timeout: 240_000,
}, async () => {
  const beforeTemp = new Set(studioTempDirs());
  const { root, client, errors, page, before, ia, buildDemo, events } = await openHome();
  expect(await refused(client, 'export', HOME, 'busy')).toMatchObject({
    message: `iteration ${ia.iteration.id} is open`,
  });
  const iteration = await buildDemo();
  expect(await refused(client, 'export', HOME, 'busy')).toMatchObject({
    message: `iteration ${iteration} is open`,
  });
  await page.accept(iteration);
  await pollStatus(client).toMatchObject({
    stage: 'pages',
    awaiting: null,
    iteration: null,
    last: { id: iteration, outcome: 'accepted' },
    dirty: false,
    pages: 1,
    states: 5,
    findings: { errors: 0, snapshot: git(root, 'rev-parse', 'HEAD:design'), outdated: false },
    proposed: 0,
  });

  const decisions = (args: Record<string, unknown>) =>
    success(client, 'decisions', args, decisionsOutput);
  const all = await decisions({ all: true });
  expect(all.partial).toBe(false);
  expect(all.decisions).toMatchObject([
    { id: 'D1', tags: ['entity:note'], proposed: false, struck: false },
    { id: 'D2', tags: ['component:Dialog'], proposed: true, struck: false },
    { id: 'D3', proposed: false, struck: true },
    { id: 'D4', replaces: 'D3', struck: false, tags: ['page:note-edit'] },
  ]);
  const [d1, d2, d3, d4] = all.decisions;
  expect(await decisions({})).toEqual({ partial: false, decisions: [d1, d2, d4] });
  expect(await decisions(HOME)).toEqual({ partial: false, decisions: [d1] });
  expect(await decisions({ ...HOME, all: true })).toEqual({ partial: false, decisions: [d1, d3] });
  expect(await status(client, { feature: 'notes' })).toMatchObject({ proposed: 1 });

  await page.post('chat', { text: 'ask' });
  await pollStatus(client).toMatchObject({ awaiting: 'owner', iteration: null });
  const ask = (await page.state()).chat.find((item) => item.kind === 'ask');
  expect(ask).toMatchObject({ text: 'Which feature first?', options: ['home', 'settings'] });
  expect(await page.post('answer', { ask: ask?.n, answer: 'home' })).toEqual({ accepted: true });
  await pollStatus(client).toMatchObject({ awaiting: null, iteration: null });
  const answer = events().find(({ type, kind }) => type === 'event' && kind === 'answer');
  expect(answer).toBeDefined();
  await expect
    .poll(events)
    .toContainEqual(expect.objectContaining({ type: 'ack', body: { id: answer?.id } }));

  const draft = join(root, 'design', 'draft.md');
  writeFileSync(draft, 'uncommitted draft\n');
  expect(await refused(client, 'export', HOME, 'check-failed')).toMatchObject({
    message: 'uncommitted design files:\ndesign/draft.md',
  });
  rmSync(draft);
  const { bundle, head, references } = await success(client, 'export', HOME, exportOutput);
  expect(bundle).toBe('design/.export/home');
  expect(head).toBe(git(root, 'rev-parse', 'HEAD'));
  expect(JSON.parse(readFileSync(join(root, bundle, 'bundle.json'), 'utf8'))).toMatchObject({
    feature: 'home',
    head,
    dirty: false,
  });
  expect(references).toMatchObject({
    index: `${bundle}/reference/index.html`,
    manifest: `${bundle}/reference/manifest.json`,
  });
  expect(references.count).toBeGreaterThan(0);
  expect(lstatSync(join(root, references.index)).isFile()).toBe(true);
  expect(JSON.parse(readFileSync(join(root, references.manifest), 'utf8'))).toHaveLength(
    references.count,
  );
  expect(snapshotOutsideDesign(root)).toEqual(before);
  await expect.poll(() => studioTempDirs().filter((dir) => !beforeTemp.has(dir))).toEqual([]);
  expect(errors).toEqual([]);
});

test('delivers the queued feature once after Accept and keeps its IA proposal off the model', {
  timeout: 180_000,
}, async () => {
  const { root, client, errors, page, result, buildDemo, checkpoint, events, before, control } =
    await openHome();
  const iteration = await buildDemo();
  writeFileSync(control, JSON.stringify({ build: 'none' }));
  expect(
    await success(client, 'open', { ...SETTINGS, spec: SPEC, code: 'SET' }, openOutput),
  ).toEqual({ url: result.url, feature: 'settings', active: false, queuedBehind: iteration });
  expect(await status(client)).toMatchObject({
    queued: 'settings',
    active: 'home',
    awaiting: 'owner',
    iteration: { id: iteration, state: 'ready' },
  });
  const settingsOpens = () =>
    events().filter(
      (event) =>
        event.type === 'event' && event.kind === 'open' && event.payload?.feature === 'settings',
    );
  expect(settingsOpens()).toEqual([]);
  const studioJson = join(root, 'design', 'studio.json');
  const reviewedStudio = readFileSync(studioJson, 'utf8');
  await page.accept(iteration);
  await pollStatus(client, SETTINGS).toMatchObject({
    active: 'settings',
    queued: null,
    stage: 'pages',
    awaiting: 'owner',
    dirty: false,
    iteration: { state: 'ready', feature: 'settings' },
  });
  const settings = await checkpoint();
  expect(settings.iteration.id).not.toBe(iteration);
  expect(settingsOpens()).toEqual([
    expect.objectContaining({ payload: { ...SETTINGS, spec: SPEC, code: 'SET' } }),
  ]);
  const delivered = settingsOpens()[0];
  expect(delivered?.id).toBeDefined();
  await expect
    .poll(events)
    .toContainEqual(expect.objectContaining({ type: 'ack', body: { id: delivered?.id } }));
  const log = events();
  const start = log.findIndex((entry) => entry.id === delivered?.id && entry.type === 'event');
  expect(log.slice(start, start + 6).map(({ type }) => type)).toEqual([
    'event',
    'reply',
    'plan',
    'write',
    'checkpoint',
    'ack',
  ]);
  expect(settingsOpens()).toHaveLength(1);
  expect(git(root, 'status', '--porcelain', '--untracked-files=all', '--', 'design/')).toBe('');
  expect(readFileSync(studioJson, 'utf8')).toBe(reviewedStudio);
  expect(git(root, 'log', '-1', '--format=%s')).toBe('design: Build the demo feature');

  // Accepting the proposal in the no-build mode only gets a reply, and leaves no iteration open.
  const head = git(root, 'rev-parse', 'HEAD');
  expect(
    await page.post('checkpoint-answer', { checkpoint: settings.card.id, action: 'accept' }),
  ).toEqual({ applied: true });
  await pollStatus(client, SETTINGS).toMatchObject({
    stage: 'pages',
    awaiting: null,
    iteration: null,
    dirty: false,
    last: { id: settings.iteration.id, outcome: 'accepted' },
  });
  expect(git(root, 'rev-parse', 'HEAD')).toBe(head);
  expect(snapshotOutsideDesign(root)).toEqual(before);
  expect(errors).toEqual([]);
});

test('a real Chromium export sends increasing progress only before its result', {
  timeout: 180_000,
}, async () => {
  const root = committedDemo();
  const output: string[] = [];
  const interval = 200;
  const server = createSdpMcp(
    { cwd: root, stdout: (data) => output.push(data), stderr: (data) => output.push(data) },
    { progressIntervalMs: interval },
  );
  const client = newClient();
  const [toServer, toClient] = InMemoryTransport.createLinkedPair();
  const notifications: unknown[] = [];
  toServer.onmessage = (message) => {
    if ('method' in message && message.method === 'notifications/progress') {
      notifications.push(message.params?.progress);
    }
  };
  const progress: number[] = [];
  try {
    await server.connect(toClient);
    await client.connect(toServer);
    const result = await success(client, 'export', HOME, exportOutput, (notice) =>
      progress.push(notice.progress),
    );
    expect(result.head).toBe(git(root, 'rev-parse', 'HEAD'));
    expect(progress.length).toBeGreaterThanOrEqual(2);
    expect(progress).toEqual(progress.map((_, index) => index + 1));
    expect(notifications).toEqual(progress);
    const atResult = [...notifications];
    await delay(2 * interval);
    expect(notifications).toEqual(atResult);
    expect(output).toEqual([]);
  } finally {
    await client.close();
    await server.close();
  }
});

test('refuses a committed model with a check error and returns its findings', {
  timeout: 180_000,
}, async () => {
  const root = committedDemo();
  const file = 'design/pages/home/overview.json';
  const page = join(root, file);
  const previous = readFileSync(page, 'utf8');
  expect(previous).toContain('"entity": "note"');
  writeFileSync(page, previous.replace('"entity": "note"', '"entity": "missing-note"'));
  commit(root, 'broken entity binding');
  const { client, errors } = await connect(root);
  const error = await refused(client, 'export', HOME, 'check-failed');
  expect(error.findings).toContainEqual(
    expect.objectContaining({
      severity: 'error',
      file,
      message: expect.stringContaining('missing-note'),
    }),
  );
  expect(existsSync(join(root, 'design/.export/home'))).toBe(false);
  expect(errors).toEqual([]);
});

test('raw stdout contains only JSON-RPC for initialize and invalid-input', {
  timeout: 180_000,
}, async () => {
  const root = project();
  const child = spawn(process.execPath, [BIN, 'mcp', '--sdp'], {
    cwd: root,
    stdio: ['pipe', 'pipe', 'ignore'],
    timeout: 10_000,
  });
  const closed = once(child, 'close');
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  function send(message: Record<string, unknown>) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  }
  const ids = [];
  try {
    send({
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'raw-sdp-test', version: '0.0.0' },
      },
    });
    for await (const line of lines) {
      const message = JSONRPCMessageSchema.parse(JSON.parse(line));
      if (!('id' in message)) continue;
      ids.push(message.id);
      if (message.id === 1) {
        expect(message).toMatchObject({ result: { serverInfo: { name: 'studio-sdp' } } });
        send({ method: 'notifications/initialized' });
        send({
          id: 2,
          method: 'tools/call',
          params: { name: 'open', arguments: { feature: 'Home_Page', spec } },
        });
      } else if (message.id === 2) {
        expect(message).toMatchObject({
          result: { isError: true, structuredContent: { code: 'invalid-input' } },
        });
        child.stdin.end();
      }
    }
    expect(await closed).toEqual([0, null]);
    expect(ids).toEqual([1, 2]);
  } finally {
    lines.close();
    child.kill('SIGKILL');
    await closed;
  }
});
