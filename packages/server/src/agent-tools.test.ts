import fs, {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { AgentTools } from './agent-tools.js';
import { Commands } from './commands.js';
import { agent, cleanup, postJson, repo, start } from './test-support.js';

const picture = 'DEFAULT.light.375.png';

function stubRender(commands: Commands) {
  return vi.spyOn(commands, 'json').mockImplementation(async (args) => {
    const dir = args[args.indexOf('--out') + 1];
    if (!dir) throw new Error('test render requires an output directory');
    writeFileSync(join(dir, picture), 'rendered picture');
    return [picture];
  });
}

afterEach(async () => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  await cleanup();
});

test('bounds concurrent agent renders and keeps every published picture readable', async () => {
  const root = repo();
  const commands = new Commands(root, '/unused');
  stubRender(commands);
  const tools = new AgentTools(root, commands);
  const results = await Promise.allSettled(
    Array.from({ length: 25 }, () => tools.render({ page: 'home' })),
  );

  expect(readdirSync(join(root, 'design/.render'))).toHaveLength(20);
  const rendered = results.slice(0, 20);
  for (const result of rendered) {
    expect(result.status).toBe('fulfilled');
    if (result.status === 'fulfilled') {
      expect(result.value).toHaveLength(1);
      for (const file of result.value) {
        expect(readFileSync(join(root, file), 'utf8')).toBe('rendered picture');
      }
    }
  }
  for (const result of results.slice(20)) {
    expect(result).toMatchObject({ status: 'rejected', reason: { code: 'render-cache-full' } });
  }

  const first = results[0];
  const firstFile = first?.status === 'fulfilled' && first.value[0];
  if (!firstFile) throw new Error('test render did not return a file');
  rmSync(dirname(join(root, firstFile)), { recursive: true });
  const next = await tools.render({ page: 'home' });
  expect(next).toHaveLength(1);
  expect(readdirSync(join(root, 'design/.render'))).toHaveLength(20);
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
  vi.spyOn(fs, 'rmSync').mockImplementationOnce(() => {
    throw failure;
  });
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  syncBuiltinESMExports();

  await expect(tools.render({ page: 'home' })).rejects.toThrow('invalid file path');
  expect(log).toHaveBeenCalledWith('studio: cannot clean a failed agent render', failure);
  await Promise.all(Array.from({ length: 19 }, () => tools.render({ page: 'home' })));
  await expect(tools.render({ page: 'home' })).rejects.toMatchObject({ code: 'render-cache-full' });
  expect(readdirSync(join(root, 'design/.render'))).toHaveLength(20);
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
  for (let i = 1; i < 20; i++) {
    const render = await postJson(first.port, '/agent/render', agent(first), { page: 'home' });
    expect(render.status).toBe(200);
  }
  const full = await postJson(first.port, '/agent/render', agent(first), { page: 'home' });
  expect.soft(full.status).toBe(409);
  expect.soft(JSON.parse(full.body)).toMatchObject({
    error: {
      code: 'render-cache-full',
      message: expect.stringContaining('--out design/.render/agent-fallback-<unique-name>'),
    },
  });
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
