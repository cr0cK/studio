import fs, { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { AgentTools } from './agent-tools.js';
import { Commands } from './commands.js';
import { agent, cleanup, postJson, repo, start } from './test-support.js';

const picture = 'DEFAULT.light.375.png';

function stubRender(commands: Commands, wait?: (dir: string) => Promise<void> | undefined) {
  return vi.spyOn(commands, 'json').mockImplementation(async (args) => {
    if (args[0] === 'check') return [];
    const out = args.indexOf('--out');
    const dir = out === -1 ? undefined : args[out + 1];
    if (!dir) throw new Error('test render requires an output directory');
    await wait?.(dir);
    writeFileSync(join(dir, picture), 'rendered picture');
    return [picture];
  });
}

afterEach(async () => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  await cleanup();
});

test('evicts the oldest finished folders as sequential renders exceed capacity', async () => {
  const root = repo();
  const commands = new Commands(root, '/unused');
  stubRender(commands);
  const tools = new AgentTools(root, commands);
  const files: string[] = [];

  for (let i = 0; i < 25; i++) {
    files.push(...(await tools.render({ page: 'home' })));
    expect(readdirSync(join(root, 'design/.render')).sort()).toEqual(
      files
        .slice(-20)
        .map((file) => basename(dirname(file)))
        .sort(),
    );
  }
  for (const file of files.slice(-20)) {
    expect(readFileSync(join(root, file), 'utf8')).toBe('rendered picture');
  }
});

test('returns 409 only while all slots are rendering and skips active folders during eviction', async () => {
  const root = repo();
  const finish: Array<() => void> = [];
  const dirs: string[] = [];
  stubRender(Commands.prototype, (dir) => {
    dirs.push(dir);
    if (finish.length < 20) {
      return new Promise<void>((resolve) => {
        finish.push(resolve);
      });
    }
  });
  const studio = await start(root);
  const render = () => postJson(studio.port, '/agent/render', agent(studio), { page: 'home' });
  const renders: ReturnType<typeof render>[] = [];
  const base = join(root, 'design/.render');

  try {
    for (let i = 0; i < 20; i++) {
      renders.push(render());
      await vi.waitFor(() => expect(dirs).toHaveLength(i + 1), { interval: 5 });
    }
    const full = await render();
    expect(full.status).toBe(409);
    expect(JSON.parse(full.body)).toMatchObject({
      error: {
        code: 'render-cache-full',
        message: 'Too many renders in flight. Retry when one finishes.',
      },
    });
    expect(readdirSync(base).sort()).toEqual(dirs.map((dir) => basename(dir)).sort());

    // Finish the third render before the second to distinguish creation from completion order.
    finish[2]?.();
    await renders[2];
    finish[1]?.();
    await renders[1];
    expect((await render()).status).toBe(200);
    expect(readdirSync(base).sort()).toEqual(
      dirs
        .filter((_, index) => index !== 1)
        .map((dir) => basename(dir))
        .sort(),
    );
  } finally {
    for (const resolve of finish) resolve();
    await Promise.allSettled(renders);
  }
  for (const reply of await Promise.all(renders)) expect(reply.status).toBe(200);
});

test('a failed render frees its folder and capacity', async () => {
  const root = repo();
  const commands = new Commands(root, '/unused');
  const run = stubRender(commands);
  run.mockResolvedValueOnce(['../outside.png']);
  const tools = new AgentTools(root, commands);
  const base = join(root, 'design/.render');

  await expect(tools.render({ page: 'home' })).rejects.toThrow('invalid file path');
  expect(readdirSync(base)).toEqual([]);
  await Promise.all(Array.from({ length: 20 }, () => tools.render({ page: 'home' })));
  expect(readdirSync(base)).toHaveLength(20);
});

test('a failed cleanup preserves the render error and keeps the remaining folder counted', async () => {
  const root = repo();
  const commands = new Commands(root, '/unused');
  stubRender(commands).mockResolvedValueOnce(['../outside.png']);
  const tools = new AgentTools(root, commands);
  const failure = Object.assign(new Error('test removal denied'), { code: 'EACCES' });
  const realRemove = fs.rmSync;
  const remove = vi.spyOn(fs, 'rmSync').mockImplementationOnce(() => {
    throw failure;
  });
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  syncBuiltinESMExports();

  await expect(tools.render({ page: 'home' })).rejects.toThrow('invalid file path');
  expect(log).toHaveBeenCalledWith('studio: cannot clean a failed agent render', failure);
  const base = join(root, 'design/.render');
  const failedFolders = readdirSync(base);
  expect(failedFolders).toHaveLength(1);
  const rendered = await Promise.all(
    Array.from({ length: 19 }, () => tools.render({ page: 'home' })),
  );
  const [oldestOutput] = rendered.flat();
  if (!oldestOutput) throw new Error('test render did not return a file');

  remove.mockImplementationOnce(() => {
    throw failure;
  });
  await expect(tools.render({ page: 'home' })).resolves.toHaveLength(1);
  expect(readdirSync(base)).toHaveLength(20);
  expect(readdirSync(base)).toContain(failedFolders[0]);
  expect(readdirSync(base)).not.toContain(basename(dirname(oldestOutput)));

  const beforeBlockedEviction = readdirSync(base).sort();
  remove.mockImplementation(() => {
    throw failure;
  });
  await expect(tools.render({ page: 'home' })).rejects.toBe(failure);
  expect(readdirSync(base).sort()).toEqual(beforeBlockedEviction);

  remove.mockImplementation(realRemove);
  await expect(tools.render({ page: 'home' })).resolves.toHaveLength(1);
  const folders = readdirSync(base);
  expect(folders).toHaveLength(20);
  expect(folders).not.toContain(failedFolders[0]);
});

test('cleans earlier agent renders on restart while preserving other artifacts', async () => {
  const root = repo();
  stubRender(Commands.prototype);
  const first = await start(root);
  const reply = await postJson(first.port, '/agent/render', agent(first), { page: 'home' });
  expect(reply.status).toBe(200);
  const [file] = JSON.parse(reply.body) as [string];
  await expect(start(root, { isStudio: async () => true, pid: 424242 })).rejects.toThrow(
    'already running',
  );
  expect(readFileSync(join(root, file), 'utf8')).toBe('rendered picture');
  await first.close();
  expect(readFileSync(join(root, file), 'utf8')).toBe('rendered picture');

  const base = join(root, 'design/.render');
  mkdirSync(join(base, 'direction-1'));
  writeFileSync(join(base, 'direction-1/index.html'), 'directions');
  mkdirSync(join(base, 'studio-notes'));
  writeFileSync(join(base, 'studio-notes/notes.txt'), 'notes');
  mkdirSync(join(base, 'studio-Keep12'));
  writeFileSync(join(base, 'studio-Keep12/notes.txt'), 'also notes');
  const staging = join(base, 'studio-CrSh12/.render-staging-123');
  mkdirSync(staging, { recursive: true });
  writeFileSync(join(staging, picture), 'partial picture');
  mkdirSync(join(base, 'studio-EmPt12'));
  writeFileSync(join(base, 'studio-AbCd12'), 'not a directory');
  symlinkSync(join(base, 'direction-1'), join(base, 'studio-LiNk12'), 'dir');

  const restarted = await start(root);
  expect(readdirSync(base).sort()).toEqual([
    'direction-1',
    'studio-AbCd12',
    'studio-Keep12',
    'studio-LiNk12',
    'studio-notes',
  ]);
  expect(readFileSync(join(base, 'direction-1/index.html'), 'utf8')).toBe('directions');
  const next = await postJson(restarted.port, '/agent/render', agent(restarted), { page: 'home' });
  expect(next.status).toBe(200);
});

test('startup cleanup and renders leave a symlinked render directory alone', async () => {
  const root = repo();
  const target = join(root, 'elsewhere');
  mkdirSync(join(target, 'studio-AbCd12'), { recursive: true });
  writeFileSync(join(target, 'studio-AbCd12', picture), 'another picture');
  symlinkSync(target, join(root, 'design/.render'), 'dir');

  const studio = await start(root);
  const reply = await postJson(studio.port, '/agent/render', agent(studio), { page: 'home' });
  expect(reply.status).toBe(400);
  expect(JSON.parse(reply.body)).toMatchObject({ error: { code: 'invalid-artifact' } });
  expect(readFileSync(join(target, 'studio-AbCd12', picture), 'utf8')).toBe('another picture');
});

test('a stale folder that cannot be removed does not prevent startup or other cleanup', async () => {
  const root = repo();
  const base = join(root, 'design/.render');
  const blocked = join(base, 'studio-AbCd12');
  mkdirSync(blocked, { recursive: true });
  mkdirSync(join(base, 'studio-CdEf34'));
  const failure = Object.assign(new Error('test removal denied'), { code: 'EACCES' });
  const realRemove = fs.rmSync;
  vi.spyOn(fs, 'rmSync').mockImplementation((path, options) => {
    if (path === blocked) throw failure;
    realRemove(path, options);
  });
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  syncBuiltinESMExports();
  await start(root);
  expect(readdirSync(base)).toEqual(['studio-AbCd12']);
  expect(log).toHaveBeenCalledWith('studio: cannot clean a stale agent render', failure);
});
