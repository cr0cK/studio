import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import {
  CallToolResultSchema,
  ErrorCode,
  JSONRPCMessageSchema,
  LATEST_PROTOCOL_VERSION,
} from '@modelcontextprotocol/sdk/types.js';
import { callStudio, readSession, studioDirOf, writeSdpState } from '@studio/server';
import { afterEach, expect, test } from 'vitest';
import { BIN } from './bridge-support.js';
import { statusOutput } from './sdp-schemas.js';
import {
  cleanupSdp,
  commit,
  connectSdp,
  expectCall,
  fakeClaude,
  git,
  project,
  spec,
  waitForStudioSession,
} from './sdp-test-support.js';
import { addDemoFonts } from './test-support.js';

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

function rawMcp(root: string, { args = [BIN, 'mcp', '--sdp'], env = {}, timeout = 45_000 } = {}) {
  const child = spawn(process.execPath, args, {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'ignore'],
    timeout,
    killSignal: 'SIGKILL',
  });
  const closed = once(child, 'close');
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const stdout: string[] = [];
  lines.on('line', (line) => stdout.push(line));
  const send = (message: Record<string, unknown>) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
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
  return {
    child,
    closed,
    send,
    call: (id: number, name: string, args: Record<string, unknown>) =>
      send({ id, method: 'tools/call', params: { name, arguments: args } }),
    async response(id: number, timeout = 2000) {
      const read = () =>
        stdout
          .map((line) => JSONRPCMessageSchema.parse(JSON.parse(line)))
          .find((message) => 'id' in message && message.id === id);
      await expect.poll(read, { timeout }).toBeDefined();
      return read();
    },
    async cleanup() {
      lines.close();
      child.stdin.destroy();
      child.kill('SIGKILL');
      await closed;
    },
  };
}

async function heldStudio(root: string, use: () => Promise<void>) {
  const env = fakeClaude(root);
  writeFileSync(env.FAKE_CLAUDE_CONTROL, '{"holdHello":true}');
  const starter = spawn(process.execPath, [BIN, 'up', '--detach'], {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: 'ignore',
  });
  const closed = once(starter, 'close');
  try {
    const session = await waitForStudioSession(root);
    await use();
    expect(
      await callStudio(session, '/sdp/status?feature=orders', undefined, AbortSignal.timeout(1000)),
    ).toMatchObject({ ok: true, value: { starting: true, active: null } });
  } finally {
    // Let the launcher reap its detached server before forcing the launcher to exit.
    starter.kill('SIGTERM');
    const kill = setTimeout(() => starter.kill('SIGKILL'), 15_000);
    try {
      await closed;
    } finally {
      clearTimeout(kill);
    }
  }
}

function observeStatus(root: string) {
  const log = join(root, '.git', 'status-requests');
  writeFileSync(log, '');
  const source = `
    import { appendFileSync } from 'node:fs';
    const fetch = globalThis.fetch;
    globalThis.fetch = (url, options) => {
      if (new URL(url).pathname === '/sdp/status') appendFileSync(${JSON.stringify(log)}, '.');
      return fetch(url, options);
    };
  `;
  const count = () => readFileSync(log, 'utf8').length;
  return {
    args: ['--import', `data:text/javascript,${encodeURIComponent(source)}`, BIN, 'mcp', '--sdp'],
    count,
    // Includes cold CLI startup. A saturated runner took about 14 s to issue the first request.
    waitForRequest: () => expect.poll(count, { timeout: 20_000 }).toBeGreaterThan(0),
  };
}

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
  const mcp = rawMcp(root, { env });
  try {
    mcp.call(2, 'open', open);
    await waitForStudioSession(root);
    expect(mcp.child.kill('SIGTERM')).toBe(true);
    // Keep stdin open so the signal, rather than EOF, must shut down the MCP server.
    expect(await mcp.closed).toEqual([0, null]);
    expect(readSession(studioDirOf(root))).toBeUndefined();
  } finally {
    await mcp.cleanup();
  }
});

test('SIGTERM interrupts the hello wait and leaves the other process’s studio running', async () => {
  const root = project({ design: true });
  await heldStudio(root, async () => {
    const { args, waitForRequest } = observeStatus(root);
    const mcp = rawMcp(root, { args });
    try {
      mcp.call(2, 'open', open);
      await waitForRequest();
      expect(mcp.child.kill('SIGTERM')).toBe(true);
      await expect.poll(() => mcp.child.exitCode, { timeout: 2000 }).toBe(0);
      expect(existsSync(join(root, 'design/pages/orders'))).toBe(false);
    } finally {
      await mcp.cleanup();
    }
  });
});

test('MCP cancellation stops polling for hello and releases the mutation queue', async () => {
  const root = project({ design: true });
  await heldStudio(root, async () => {
    const { args, count, waitForRequest } = observeStatus(root);
    const mcp = rawMcp(root, { args });
    try {
      mcp.call(2, 'open', open);
      await waitForRequest();
      mcp.send({ method: 'notifications/cancelled', params: { requestId: 2 } });
      // The SDK drops responses for a cancelled call. The next mutation must still finish.
      mcp.call(3, 'export', { ...notes, out: '..' });
      expect(await mcp.response(3)).toMatchObject({
        result: { isError: true, structuredContent: { code: 'invalid-path' } },
      });
      const atCancellation = count();
      await delay(600);
      expect(count()).toBe(atCancellation);
      expect(existsSync(join(root, 'design/pages/orders'))).toBe(false);
    } finally {
      await mcp.cleanup();
    }
  });
});

test('MCP cancellation stops the detached startup that open launched', async () => {
  const root = project({ design: true });
  const env = fakeClaude(root);
  writeFileSync(env.FAKE_CLAUDE_CONTROL, '{"holdHello":true}');
  const mcp = rawMcp(root, { env });
  try {
    mcp.call(2, 'open', open);
    await waitForStudioSession(root);
    mcp.send({ method: 'notifications/cancelled', params: { requestId: 2 } });
    mcp.call(3, 'export', { ...notes, out: '..' });
    expect(await mcp.response(3)).toMatchObject({
      result: { isError: true, structuredContent: { code: 'invalid-path' } },
    });
    expect(readSession(studioDirOf(root))).toBeUndefined();
  } finally {
    await mcp.cleanup();
  }
});

test('export checks iteration, dirty files, and HOF stage in order', async () => {
  const root = project({ design: true });
  const studio = join(root, 'design', 'studio.json');
  writeFileSync(studio, readFileSync(studio, 'utf8').replace('"pages"', '"ia"'));
  const ignore = join(root, 'design', '.gitignore');
  writeFileSync(ignore, `${readFileSync(ignore, 'utf8')}/ignored.md\n`);
  commit(root, 'ia');
  writeFileSync(join(root, 'design', 'ignored.md'), 'ignored draft');
  const client = await connectSdp(root);
  const status = await client.callTool({ name: 'status', arguments: notes });
  expect(status.structuredContent).toMatchObject({ dirty: false });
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

test('status and export compare an index-only removal against the work tree', async () => {
  const root = project({ design: true });
  const studio = join(root, 'design', 'studio.json');
  writeFileSync(studio, readFileSync(studio, 'utf8').replace('"pages"', '"ia"'));
  commit(root, 'ia');
  const path = 'design/kit/web/Switch.css';
  const original = readFileSync(join(root, path), 'utf8');
  const client = await connectSdp(root);
  const status = () => client.callTool({ name: 'status', arguments: notes });

  expect(git(root, 'status', '--porcelain')).toBe('');
  git(root, 'rm', '--cached', '--', path);
  expect(readFileSync(join(root, path), 'utf8')).toBe(original);
  expect((await status()).structuredContent).toMatchObject({ dirty: false });
  await expectCall(
    client,
    'export',
    notes,
    error('stage', 'the model is at stage ia; export needs stage pages'),
  );

  writeFileSync(join(root, path), `${original}\n`);
  expect((await status()).structuredContent).toMatchObject({ dirty: true });
  await expectCall(
    client,
    'export',
    notes,
    error('check-failed', `uncommitted design files:\n${path}`),
  );
});

test('status ignores design files outside the sparse checkout', async () => {
  const root = project({ design: true });
  const path = 'design/kit/web/Switch.css';
  git(root, 'sparse-checkout', 'set', '--no-cone', '/*', `!/${path}`);
  expect(existsSync(join(root, path))).toBe(false);
  const client = await connectSdp(root);
  const status = await client.callTool({ name: 'status', arguments: notes });
  expect(status.structuredContent).toMatchObject({ dirty: false });
});

test.each([
  { signal: 'SIGTERM', code: 143, deadline: 17_000 },
  { signal: 'SIGINT', code: 130, deadline: 2000 },
] as const)(
  '$signal stops a held export and removes its committed model copy',
  async ({ signal, code, deadline }) => {
    const root = project({ design: true });
    addDemoFonts(join(root, 'design'));
    commit(root, 'fixture fonts');
    const temp = join(root, '.git', 'export-tmp');
    const held = join(root, '.git', 'export-held');
    mkdirSync(temp);
    const args = { ...notes, out: 'handoff' };
    const start = (hold: boolean) => {
      const source = `
      import { writeFileSync } from 'node:fs';
      import { setTimeout as delay } from 'node:timers/promises';
      import { main } from ${JSON.stringify(join(dirname(BIN), 'index.js'))};
      import { noBrowserReferences } from ${JSON.stringify(join(dirname(BIN), 'test-support.js'))};
      process.exitCode = await main(['mcp', '--sdp'], {
        cwd: process.cwd(), stdout: () => {}, stderr: () => {},
        critic: {
          runRenderChecks: async () => [],
          renderPictures: async () => ({ written: [], findings: [] }),
          renderReferences: async (options) => {
            if (${hold}) {
              writeFileSync(${JSON.stringify(held)}, '');
              await delay(60_000);
            }
            return noBrowserReferences(options);
          },
        },
      });
    `;
      return rawMcp(root, {
        args: ['--input-type=module', '-e', source],
        env: { TMPDIR: temp },
        // Above the cold start, the hold wait and the SIGTERM deadline together.
        timeout: 40_000,
      });
    };

    const lock = join(root, 'handoff.lock');
    const mcp = start(true);
    try {
      mcp.call(2, 'export', args);
      // A cold child imports the CLI and runs export's git and model steps first: about 1 s
      // locally, over 5 s on a loaded CI runner.
      await expect.poll(() => existsSync(held), { timeout: 15_000 }).toBe(true);
      expect(readdirSync(temp)).toEqual([expect.stringMatching(/^studio-export-/)]);
      // HOF publishes under a synchronous lock after rendering. Seed an interrupted lock for retry.
      if (signal === 'SIGTERM') writeFileSync(lock, `${mcp.child.pid}\n`);
      expect(mcp.child.kill(signal)).toBe(true);
      await expect.poll(() => mcp.child.exitCode, { timeout: deadline }).toBe(code);
      expect(await mcp.closed).toEqual([code, null]);
      expect(readdirSync(temp)).toEqual([]);
      expect(existsSync(join(root, 'handoff'))).toBe(false);
    } finally {
      await mcp.cleanup();
    }

    if (signal === 'SIGTERM') {
      const retry = start(false);
      try {
        retry.call(2, 'export', args);
        expect(await retry.response(2, 15_000)).toMatchObject({
          result: {
            structuredContent: { bundle: 'handoff', head: git(root, 'rev-parse', 'HEAD') },
          },
        });
        expect(existsSync(lock)).toBe(false);
        retry.child.stdin.end();
        expect(await retry.closed).toEqual([0, null]);
      } finally {
        await retry.cleanup();
      }
    }
  },
);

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
    awaiting: 'owner',
    stage: 'pages',
    dirty: true,
    active: 'home',
    queued: 'notes',
    iteration: { id: 3, state: 'ready', feature: 'home' },
    last: { id: 1, outcome: 'accepted' },
    pages: 3,
    states: 12,
  };
  for (const [outcome, state, awaiting] of [
    ['ready', 'ready', 'owner'],
    ['accepting', 'accepting', null],
    ['failed', 'failed', 'owner'],
    ['refusing', 'refusing', 'owner'],
    ['planned', 'failed', 'owner'],
    ['working', 'failed', 'owner'],
  ]) {
    const contents = `${history.join('\n')}\n${JSON.stringify({ id: 3, outcome, feature: 'home' })}\n`;
    writeFileSync(journal, contents);
    await expectCall(client, 'status', notes, {
      ...expected,
      awaiting,
      iteration: { ...expected.iteration, state },
    });
    expect(readFileSync(journal, 'utf8')).toBe(contents);
  }
  writeFileSync(join(root, 'design', 'studio.json'), '{}');
  await expectCall(client, 'status', notes, {
    ...expected,
    stage: null,
    iteration: { ...expected.iteration, state: 'failed' },
  });
  writeFileSync(journal, `${history.join('\n')}\n`);
  await expectCall(client, 'status', notes, {
    ...expected,
    stage: null,
    iteration: null,
    awaiting: null,
  });
});

test('reports the same awaiting status offline and during Accept recovery', async () => {
  const root = project({ design: true });
  const dir = studioDirOf(root);
  mkdirSync(dir);
  writeSdpState(dir, { active: notes.feature, queued: null });
  const head = git(root, 'rev-parse', 'HEAD');
  const branch = git(root, 'branch', '--show-current');
  const model = join(root, 'design', 'studio.json');
  writeFileSync(model, readFileSync(model, 'utf8').replace('"Notes"', '"My Notes"'));
  git(root, 'add', '--', 'design/studio.json');
  const tree = git(root, 'write-tree');
  const pendingCommit = git(root, 'commit-tree', tree, '-p', head, '-m', 'design: Notes');
  git(root, 'reset', '-q', '--', 'design/studio.json');
  const started = '2026-12-02T00:00:00.000Z';
  const ready = {
    id: 1,
    request: 'Design the notes',
    annotations: [],
    branch,
    baseline: head,
    feature: notes.feature,
    started,
    ready: started,
    snapshot: git(root, 'rev-parse', `${pendingCommit}:design`),
    summary: 'Notes',
    ended: null,
  };
  const records = [
    { ...ready, ready: null, snapshot: null, summary: null, outcome: 'planned' },
    { ...ready, outcome: 'ready' },
    { ...ready, outcome: 'accepting' },
  ];
  writeFileSync(
    join(dir, 'iterations.jsonl'),
    `${records.map((record) => JSON.stringify(record)).join('\n')}\n`,
  );
  const operation = {
    type: 'accept',
    id: 1,
    revision: 3,
    intent: { branch, head, commit: pendingCommit },
  };
  writeFileSync(join(dir, 'iteration-operations.jsonl'), `${JSON.stringify(operation)}\n`);

  const env = fakeClaude(root);
  const gate = join(root, '.git', 'accept-recovery');
  execFileSync('mkfifo', [gate]);
  // Hold the ref lookup in recoverAccept until both status reads have completed.
  writeFileSync(
    join(root, '.git', 'test-bin', 'git'),
    `#!/bin/sh
export PATH="\${PATH#*:}"
case "$*" in
  *' show-ref --exists '*) IFS= read -r release < .git/accept-recovery ;;
esac
exec git "$@"
`,
    { mode: 0o755 },
  );
  const fd = openSync(gate, constants.O_RDWR);
  try {
    const client = await connectSdp(root, env);
    const status = async () =>
      statusOutput.parse(
        (await client.callTool({ name: 'status', arguments: notes })).structuredContent,
      );
    const offline = await status();
    expect(offline).toMatchObject({ running: false });
    const iteration = { id: 1, state: 'accepting', feature: notes.feature };
    const opening = client.callTool({ name: 'open', arguments: { ...notes, spec } });
    void opening.catch(() => undefined);
    try {
      // The restarted studio serves status before the agent's hello can finish.
      await waitForStudioSession(root);
      const live = await status();
      expect(live).toMatchObject({ running: true, iteration });
      expect(offline.awaiting).toBe(live.awaiting);
      expect(offline).toMatchObject({ awaiting: null, iteration });
    } finally {
      writeSync(fd, '\n');
      expect(await opening).toMatchObject({
        structuredContent: { active: true, queuedBehind: null },
      });
    }
    expect(await status()).toMatchObject({
      awaiting: 'owner',
      iteration: { ...iteration, state: 'ready' },
    });
  } finally {
    closeSync(fd);
  }
});
