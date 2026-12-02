import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CallToolResultSchema,
  ErrorCode,
  LATEST_PROTOCOL_VERSION,
} from '@modelcontextprotocol/sdk/types.js';
import { readSession, studioDirOf, writeSdpState } from '@studio/server';
import { afterEach, expect, test } from 'vitest';
import { BIN } from './bridge-support.js';
import {
  cleanupSdp,
  commit,
  connectSdp,
  expectCall,
  fakeClaude,
  git,
  project,
  spec,
} from './sdp-test-support.js';

afterEach(cleanupSdp);

const error = (code: string, message: unknown = expect.any(String)) => ({ code, message });
const open = { feature: 'orders', spec };
const notes = { feature: 'notes' };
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

test('advertises strict inputs and validates successes and errors through the SDK client', async () => {
  const client = await connectSdp(project());
  expect(client.getServerVersion()?.name).toBe('studio-sdp');
  const { tools } = await client.listTools();
  expect(tools.map((tool) => [tool.name, Object.keys(tool.inputSchema.properties ?? {})])).toEqual([
    ['open', ['feature', 'spec', 'code']],
    ['status', ['feature']],
    ['decisions', ['feature', 'all']],
    ['export', ['feature', 'out']],
  ]);
  for (const { inputSchema, outputSchema } of tools) {
    expect(inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
    expect(outputSchema).toMatchObject({
      type: 'object',
      anyOf: [
        { type: 'object', additionalProperties: false },
        { type: 'object', additionalProperties: false, required: ['code', 'message'] },
      ],
    });
  }
  await expectCall(client, 'decisions', {}, { decisions: [], partial: false });
  await expectCall(client, 'decisions', { feature: 'Orders' }, error('invalid-input'));
  await expectCall(client, 'open', { ...open, code: '1-c' }, error('invalid-input'));
  await expectCall(
    client,
    'status',
    { ...open },
    error('invalid-input', expect.stringContaining('spec')),
  );
  await expect(client.callTool({ name: 'missing' })).rejects.toMatchObject({
    code: ErrorCode.InvalidParams,
  });
  await expect(
    client.request({ method: 'tools/call', params: { arguments: {} } }, CallToolResultSchema),
  ).rejects.toMatchObject({ code: ErrorCode.InternalError });
});

test('open refuses an unborn repo without creating design or changing the index', async () => {
  const root = project({ committed: false });
  const client = await connectSdp(root);
  await expectCall(client, 'open', open, error('no-commit'));
  expect(existsSync(join(root, 'design'))).toBe(false);
  expect(git(root, 'status', '--porcelain')).toBe('?? ORD.md');
});

test('open returns schema findings for a malformed design and writes nothing', async () => {
  const root = project({ design: true });
  writeFileSync(join(root, 'design', 'studio.json'), '{');
  const before = git(root, 'rev-parse', 'HEAD');
  const client = await connectSdp(root);
  await client.listTools();
  await expectCall(client, 'open', open, {
    ...error('invalid-model'),
    findings: [
      expect.objectContaining({ check: 'schema', file: 'design/studio.json', severity: 'error' }),
    ],
  });
  expect(git(root, 'rev-parse', 'HEAD')).toBe(before);
  expect(git(root, 'status', '--porcelain')).toBe('M design/studio.json');
  expect(existsSync(join(root, 'design', 'pages', 'orders'))).toBe(false);
});

test('status, filtered decisions and export require an existing feature', async () => {
  const client = await connectSdp(project());
  for (const tool of ['status', 'decisions', 'export']) {
    await expectCall(client, tool, notes, error('unknown-feature', 'unknown feature notes'));
  }
});

test('rejects missing specs, parent traversal and symlinks escaping the product repo', async () => {
  const root = project({ design: true });
  const outside = project();
  symlinkSync(outside, join(root, 'outside'));
  const client = await connectSdp(root);
  for (const spec of ['missing.md', 'outside/ORD.md', '../ORD.md', 'design']) {
    await expectCall(client, 'open', { ...open, spec }, error('invalid-path'));
  }
  for (const out of ['outside/future/bundle', '..']) {
    await expectCall(client, 'export', { ...notes, out }, error('invalid-path'));
  }
});

test('every tool reports a non-repository as a structured studio failure', async () => {
  const root = project();
  const outside = join(root, '.git');
  const client = await connectSdp(outside);
  for (const [tool, args] of [
    ['open', open],
    ['status', notes],
    ['decisions', {}],
    ['export', notes],
  ] as const) {
    await expectCall(client, tool, args, error('studio-failed', 'not a git repository'));
  }
});

test('SIGTERM exits cleanly while open is waiting for a detached startup', async () => {
  const root = project({ design: true });
  const env = fakeClaude(root);
  writeFileSync(env.FAKE_CLAUDE_CONTROL, '{"holdHello":true}');
  const child = spawn(process.execPath, [BIN, 'mcp', '--sdp'], {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: ['pipe', 'ignore', 'ignore'],
    timeout: 15_000,
    killSignal: 'SIGKILL',
  });
  const closed = once(child, 'close');
  const send = (message: Record<string, unknown>) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  try {
    send({
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'signal-test', version: '0.0.0' },
      },
    });
    send({ method: 'notifications/initialized' });
    send({ id: 2, method: 'tools/call', params: { name: 'open', arguments: open } });
    await expect.poll(() => readSession(studioDirOf(root)), { timeout: 10_000 }).toBeDefined();
    expect(child.kill('SIGTERM')).toBe(true);
    // Keep stdin open so the signal, rather than EOF, must shut down the MCP server.
    expect(await closed).toEqual([0, null]);
    expect(readSession(studioDirOf(root))).toBeUndefined();
  } finally {
    child.stdin.destroy();
    child.kill('SIGKILL');
    await closed;
  }
});

test('export checks iteration, dirty files, and HOF stage in order', async () => {
  const root = project({ design: true });
  const studio = join(root, 'design', 'studio.json');
  writeFileSync(studio, readFileSync(studio, 'utf8').replace('"pages"', '"ia"'));
  commit(root, 'ia');
  const client = await connectSdp(root);
  await expectCall(
    client,
    'export',
    notes,
    error('stage', 'the model is at stage ia; export needs stage pages'),
  );
  writeFileSync(join(root, 'design', 'draft.md'), 'draft');
  await expectCall(
    client,
    'export',
    notes,
    error('check-failed', 'uncommitted design files:\ndesign/draft.md'),
  );
  mkdirSync(studioDirOf(root));
  writeFileSync(join(studioDirOf(root), 'iterations.jsonl'), '{"id":7,"outcome":"working"}\n');
  await expectCall(client, 'export', notes, error('busy', 'iteration 7 is open'));
});

test('reports every offline status field using disk state, journal and page schemas', async () => {
  const root = project({ design: true });
  mkdirSync(studioDirOf(root));
  writeSdpState(studioDirOf(root), {
    active: 'home',
    queued: { feature: 'notes', spec, code: 'ORD' },
  });
  const journal = join(studioDirOf(root), 'iterations.jsonl');
  const history = [
    '{"id":1,"outcome":"accepted","feature":"notes"}',
    '{"id":2,"outcome":"abandoned","feature":"home"}',
  ];
  writeFileSync(join(root, 'design', 'pages', 'notes', 'broken.json'), '{');
  const client = await connectSdp(root);
  const expected = {
    ...emptyStatus,
    stage: 'pages',
    dirty: true,
    active: 'home',
    queued: 'notes',
    iteration: { id: 3, state: 'ready', feature: 'home' },
    last: { id: 1, outcome: 'accepted' },
    pages: 3,
    states: 12,
  };
  for (const outcome of ['ready', 'planned', 'working']) {
    const contents = `${history.join('\n')}\n${JSON.stringify({ id: 3, outcome, feature: 'home' })}\n`;
    writeFileSync(journal, contents);
    await expectCall(client, 'status', notes, {
      ...expected,
      iteration: { ...expected.iteration, state: outcome === 'ready' ? 'ready' : 'failed' },
    });
    expect(readFileSync(journal, 'utf8')).toBe(contents);
  }
  writeFileSync(join(root, 'design', 'studio.json'), '{}');
  await expectCall(client, 'status', notes, {
    ...expected,
    stage: null,
    iteration: { ...expected.iteration, state: 'failed' },
  });
});
