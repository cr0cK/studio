import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { StudioStartError, startStudio } from './studio.js';
import { agent, cleanup, http, owner, ports, postJson, repo, start } from './test-support.js';

afterEach(cleanup);

const PAGE = 'studio page';

describe('safety (LIV §2)', () => {
  test('no cookie: 401 with the page that says what to open', async () => {
    const studio = await start(repo());
    for (const path of ['/', '/api/state', '/api/stream', '/assets/app.js']) {
      const res = await http(studio.port, { path });
      expect(res.status, path).toBe(401);
      expect(res.body).toContain('Open the URL that studio up printed');
    }
    const post = await http(studio.port, {
      method: 'POST',
      path: '/api/chat',
      headers: { origin: `http://127.0.0.1:${studio.port}`, 'content-type': 'application/json' },
      body: '{"text":"hi"}',
    });
    expect(post.status).toBe(401);
  });

  test('a wrong token, as cookie or as ?t=, is refused', async () => {
    const studio = await start(repo());
    const wrong = `${studio.token.slice(0, -1)}${studio.token.endsWith('A') ? 'B' : 'A'}`;
    const cookie = await http(studio.port, {
      path: '/api/state',
      headers: { cookie: `studio_${studio.port}=${wrong}` },
    });
    expect(cookie.status).toBe(401);
    const query = await http(studio.port, { path: `/?t=${wrong}` });
    expect(query.status).toBe(401);
    expect(query.headers['set-cookie']).toBeUndefined();
    const short = await http(studio.port, {
      path: '/api/state',
      headers: { cookie: `studio_${studio.port}=x` },
    });
    expect(short.status).toBe(401);
  });

  test('the cookie exchange: ?t= sets an HttpOnly SameSite=Strict cookie and redirects without t', async () => {
    const studio = await start(repo());
    const res = await http(studio.port, { path: `/?x=1&t=${studio.token}` });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/?x=1');
    expect(res.headers['set-cookie']).toEqual([
      `studio_${studio.port}=${studio.token}; HttpOnly; SameSite=Strict; Path=/`,
    ]);
    const page = await http(studio.port, {
      path: '/',
      headers: { cookie: `other=1; studio_${studio.port}=${studio.token}` },
    });
    expect(page.status).toBe(200);
    expect(page.body).toContain(PAGE);
    expect(page.headers['content-security-policy']).toContain("frame-ancestors 'none'");
  });

  test('a wrong Host is refused, with a valid cookie too', async () => {
    const studio = await start(repo());
    for (const host of [
      'evil.example',
      `evil.example:${studio.port}`,
      '127.0.0.1',
      `127.0.0.1:${studio.port + 1}`,
    ]) {
      const res = await http(studio.port, {
        path: '/api/state',
        headers: { host, cookie: owner(studio).cookie },
      });
      expect(res.status, host).toBe(403);
    }
    const bearer = await http(studio.port, {
      path: '/agent/next',
      headers: { host: 'evil.example', authorization: `Bearer ${studio.token}` },
    });
    expect(bearer.status).toBe(403);
    for (const host of [
      `127.0.0.1:${studio.port}`,
      `localhost:${studio.port}`,
      `LOCALHOST:${studio.port}`,
    ]) {
      const ok = await http(studio.port, {
        path: '/api/state',
        headers: { host, cookie: owner(studio).cookie },
      });
      expect(ok.status, host).toBe(200);
    }
  });

  test('a state-changing request needs the studio Origin', async () => {
    const studio = await start(repo());
    const post = (headers: Record<string, string>) =>
      http(studio.port, {
        method: 'POST',
        path: '/api/chat',
        headers: { cookie: owner(studio).cookie, 'content-type': 'application/json', ...headers },
        body: '{"text":"hello"}',
      });
    expect((await post({})).status).toBe(403); // no Origin
    expect((await post({ origin: 'http://evil.example' })).status).toBe(403);
    expect((await post({ origin: `http://127.0.0.1:${studio.port + 1}` })).status).toBe(403);
    expect((await post({ origin: `https://127.0.0.1:${studio.port}` })).status).toBe(403);
    expect((await post({ origin: 'null' })).status).toBe(403);
    expect(studio.bridge.store.events).toHaveLength(0);
    expect((await post({ origin: `http://127.0.0.1:${studio.port}` })).status).toBe(200);
    expect((await post({ origin: `http://localhost:${studio.port}` })).status).toBe(200);
    expect(studio.bridge.store.events).toHaveLength(2);
  });

  test('a state-changing request is a POST with a JSON body: a GET never reaches a POST route', async () => {
    const studio = await start(repo());
    const get = await http(studio.port, { path: '/api/chat?text=hello', headers: owner(studio) });
    expect(get.status).toBe(405);
    expect(get.headers.allow).toBe('POST');
    for (const method of ['PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']) {
      const res = await http(studio.port, {
        method,
        path: '/api/chat',
        headers: owner(studio),
        body: '{"text":"x"}',
      });
      expect(res.status, method).toBe(405);
    }
    const form = await http(studio.port, {
      method: 'POST',
      path: '/api/chat',
      headers: { ...owner(studio), 'content-type': 'application/x-www-form-urlencoded' },
      body: 'text=hello',
    });
    expect(form.status).toBe(415);
    const jsonp = await http(studio.port, {
      method: 'POST',
      path: '/api/chat',
      headers: { ...owner(studio), 'content-type': 'application/jsonp' },
      body: '{"text":"hello"}',
    });
    expect(jsonp.status).toBe(415);
    const withCharset = await http(studio.port, {
      method: 'POST',
      path: '/agent/hello',
      headers: { ...agent(studio), 'content-type': 'Application/JSON; charset=utf-8' },
      body: '{}',
    });
    expect(withCharset.status).toBe(200);
    const badHello = await http(studio.port, {
      method: 'POST',
      path: '/agent/hello',
      headers: agent(studio),
      body: 'nope',
    });
    expect(badHello.status).toBe(400);
    const notJson = await http(studio.port, {
      method: 'POST',
      path: '/api/chat',
      headers: owner(studio),
      body: 'nope',
    });
    expect(notJson.status).toBe(400);
    const agentGet = await http(studio.port, { path: '/agent/ack?id=1', headers: agent(studio) });
    expect(agentGet.status).toBe(405);
    expect(studio.bridge.store.events.filter((e) => e.kind === 'message')).toHaveLength(0);
  });

  test('a body over the limit is refused', async () => {
    const studio = await start(repo());
    const res = await http(studio.port, {
      method: 'POST',
      path: '/api/chat',
      headers: owner(studio),
      body: JSON.stringify({ text: 'x'.repeat(300_000) }),
    });
    expect(res.status).toBe(413);
  });

  test('agent requests: a valid bearer needs no cookie nor Origin; a wrong one is refused; a cookie alone is not enough', async () => {
    const studio = await start(repo());
    const hello = await http(studio.port, {
      method: 'POST',
      path: '/agent/hello',
      headers: agent(studio),
      body: '{}',
    });
    expect(hello.status).toBe(200);
    expect(JSON.parse(hello.body)).toMatchObject({ mode: 'channel', pending: [], iteration: null });
    const wrong = await http(studio.port, {
      method: 'POST',
      path: '/agent/hello',
      headers: { ...agent(studio), authorization: 'Bearer nope' },
      body: '{}',
    });
    expect(wrong.status).toBe(401);
    const cookieOnly = await http(studio.port, {
      method: 'POST',
      path: '/agent/hello',
      headers: owner(studio),
      body: '{}',
    });
    expect(cookieOnly.status).toBe(401);
    // A valid cookie does not rescue a wrong bearer.
    const both = await http(studio.port, {
      path: '/api/state',
      headers: { ...owner(studio), authorization: 'Bearer nope' },
    });
    expect(both.status).toBe(401);
  });

  test('two studios in two checkouts on two ports each refuse the other cookie', async () => {
    const a = await start(repo());
    const b = await start(repo());
    expect(a.port).not.toBe(b.port);
    expect(a.token).not.toBe(b.token);
    const cookieA = `studio_${a.port}=${a.token}`;
    // Browsers send the cookies of every studio on 127.0.0.1: each reads only its own.
    const both = await http(b.port, {
      path: '/api/state',
      headers: { cookie: `${cookieA}; studio_${b.port}=${b.token}` },
    });
    expect(both.status).toBe(200);
    const onlyA = await http(b.port, { path: '/api/state', headers: { cookie: cookieA } });
    expect(onlyA.status).toBe(401);
    const renamed = await http(b.port, {
      path: '/api/state',
      headers: { cookie: `studio_${b.port}=${a.token}` },
    });
    expect(renamed.status).toBe(401);
    const reverse = await http(a.port, {
      path: '/api/state',
      headers: { cookie: `studio_${b.port}=${b.token}` },
    });
    expect(reverse.status).toBe(401);
    // Each one's own cookie works on its own port.
    expect((await http(a.port, { path: '/api/state', headers: { cookie: cookieA } })).status).toBe(
      200,
    );
    // And a token of the other is no bearer either.
    expect(
      (await http(b.port, { path: '/agent/next', headers: { authorization: `Bearer ${a.token}` } }))
        .status,
    ).toBe(401);
  });

  test('static files stay inside the page directory', async () => {
    const studio = await start(repo());
    for (const path of [
      '/..%2f..%2fetc/passwd',
      '/%2e%2e/%2e%2e/etc/passwd',
      '/assets/../../x',
      '/%zz',
    ]) {
      const res = await http(studio.port, { path, headers: owner(studio) });
      expect(res.body, path).not.toContain('root:');
      expect([200, 400, 404], path).toContain(res.status);
    }
    expect((await http(studio.port, { path: '/assets/app.js', headers: owner(studio) })).body).toBe(
      'console.log(1)',
    );
    expect(
      (await http(studio.port, { path: '/assets/missing.js', headers: owner(studio) })).status,
    ).toBe(404);
  });
});

describe('start (LIV §1)', () => {
  test('listens on 127.0.0.1 only, writes session.json at mode 0600 once it listens, removes it with the lock when it stops', async () => {
    const root = repo();
    const studio = await start(root);
    const dir = join(root, 'design', '.studio');
    const session = JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8'));
    expect(session).toEqual({ port: studio.port, token: studio.token, pid: process.pid });
    expect(statSync(join(dir, 'session.json')).mode & 0o777).toBe(0o600);
    expect(Buffer.from(studio.token, 'base64url')).toHaveLength(32);
    expect(studio.url).toBe(`http://127.0.0.1:${studio.port}/?t=${studio.token}`);
    expect(readFileSync(join(dir, 'lock'), 'utf8').trim()).toBe(String(process.pid));
    await studio.close();
    expect(() => statSync(join(dir, 'session.json'))).toThrow();
    expect(() => statSync(join(dir, 'lock'))).toThrow();
  });

  test('a directory in place of a log fails the start and leaves no lock', async () => {
    const root = repo();
    const dir = join(root, 'design', '.studio');
    const log = join(dir, 'events.jsonl');
    mkdirSync(log, { recursive: true });

    const starting = start(root);
    await expect(starting).rejects.toThrow(StudioStartError);
    await expect(starting).rejects.toThrow(`cannot open store at ${log} (EISDIR)`);
    expect(() => statSync(join(dir, 'lock'))).toThrow();
  });

  test('a link at a store file or at .studio is never written through', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'studio-outside-'));
    const target = join(outside, 'victim');
    writeFileSync(target, 'keep\n');
    for (const name of [
      'events.jsonl',
      'acks.jsonl',
      'chat.jsonl',
      'lock.tmp-4242',
      'session.json.4242.tmp',
    ]) {
      const root = repo();
      const dir = join(root, 'design', '.studio');
      mkdirSync(dir, { recursive: true });
      symlinkSync(target, join(dir, name));
      let studio: Awaited<ReturnType<typeof start>> | undefined;
      try {
        studio = await start(root, { pid: 4242 });
        await postJson(studio.port, '/api/chat', owner(studio), { text: 'x' });
        await postJson(studio.port, '/agent/ack', agent(studio), { id: 1 });
      } catch {
        // refusing to start is as good
      }
      expect(readFileSync(target, 'utf8'), name).toBe('keep\n');
      await studio?.close();
    }
    const root = repo();
    mkdirSync(join(root, 'design', '.studio-real'));
    symlinkSync(join(root, 'design', '.studio-real'), join(root, 'design', '.studio'));
    await expect(start(root)).rejects.toThrow('is a link');
    const real = repo();
    rmSync(join(real, 'design'), { recursive: true });
    symlinkSync(outside, join(real, 'design'));
    await expect(start(real)).rejects.toThrow('is a link');
    expect(readdirSync(outside).sort()).toEqual(['victim']);
  });

  test.each(['design', 'design/.studio'])('refuses a regular file at %s', async (path) => {
    const root = repo();
    const file = join(root, path);
    rmSync(file, { recursive: true, force: true });
    writeFileSync(file, '');

    await expect(start(root)).rejects.toThrow(`${file} is not a directory`);
  });

  test('reports the path and code when inspecting a directory fails', async () => {
    const root = join(repo(), 'file');
    writeFileSync(root, '');

    const starting = start(root);
    await expect(starting).rejects.toThrow(StudioStartError);
    await expect(starting).rejects.toThrow(`cannot inspect ${join(root, 'design')} (ENOTDIR)`);
  });

  test.skipIf(process.getuid?.() === 0 || process.platform === 'win32')(
    'reports the path and code when creating the store directory fails',
    async () => {
      const root = repo();
      const design = join(root, 'design');
      chmodSync(design, 0o555);
      try {
        const starting = start(root);
        await expect(starting).rejects.toThrow(StudioStartError);
        await expect(starting).rejects.toThrow(`cannot create ${join(design, '.studio')} (EACCES)`);
      } finally {
        chmodSync(design, 0o755);
      }
    },
  );

  test('reports the path and code when acquiring the lock fails', async () => {
    const root = repo();
    const lock = join(root, 'design', '.studio', 'lock');
    mkdirSync(lock, { recursive: true });

    const starting = start(root);
    await expect(starting).rejects.toThrow(StudioStartError);
    await expect(starting).rejects.toThrow(`cannot acquire lock at ${lock} (EISDIR)`);
  });

  test('a design/.studio/ tracked by git is not replayed: the studio refuses to start', async () => {
    const root = repo();
    const dir = join(root, 'design', '.studio');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'events.jsonl'),
      `${JSON.stringify({ id: 1, kind: 'message', at: 'x', payload: { text: 'planted' } })}\n`,
    );
    execFileSync('git', ['add', '-f', 'design/.studio/events.jsonl'], { cwd: root });
    await expect(start(root)).rejects.toThrow('tracked by git');
    expect(() => statSync(join(dir, 'lock'))).toThrow();
  });

  test('the studio refuses to start when git cannot read the index', async () => {
    const root = repo();
    writeFileSync(join(root, '.git', 'index'), 'corrupt index');

    const starting = start(root);
    await expect(starting).rejects.toThrow(StudioStartError);
    await expect(starting).rejects.toThrow(
      'studio up needs a git checkout. The tracked-store check could not run.',
    );
  });

  test('the studio refuses to start when design/.Studio/ is tracked by git', async () => {
    const root = repo();
    const dir = join(root, 'design', '.Studio');
    mkdirSync(dir);
    writeFileSync(join(dir, 'events.jsonl'), '');
    execFileSync('git', ['add', '-f', 'design/.Studio/events.jsonl'], { cwd: root });

    await expect(start(root)).rejects.toThrow('tracked by git');
  });

  test('the studio refuses to start when a nested design repository tracks .studio/', async () => {
    const root = repo();
    const design = join(root, 'design');
    execFileSync('git', ['init', '-q'], { cwd: design });
    mkdirSync(join(design, '.studio'));
    writeFileSync(join(design, '.studio', 'events.jsonl'), '');
    execFileSync('git', ['add', '-f', '.studio/events.jsonl'], { cwd: design });

    await expect(start(root)).rejects.toThrow('tracked by git');
  });

  test('a new token at each run', async () => {
    const root = repo();
    const first = await start(root);
    const token = first.token;
    await first.close();
    expect((await start(root)).token).not.toBe(token);
  });

  const occupy = async (port: number) => {
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(port, '127.0.0.1', resolve));
    return blocker;
  };

  test('the port is the first free of the range', async () => {
    const range = ports(3);
    const blockers = [await occupy(range.first), await occupy(range.first + 1)];
    try {
      expect((await start(repo(), { ports: range })).port).toBe(range.first + 2);
    } finally {
      for (const s of blockers) s.close();
    }
  });

  test('with no free port in the range it says so', async () => {
    const range = ports(2);
    const blockers = [await occupy(range.first), await occupy(range.last)];
    try {
      await expect(start(repo(), { ports: range })).rejects.toThrow(
        `no free port in ${range.first}-${range.last}`,
      );
    } finally {
      for (const s of blockers) s.close();
    }
  });

  test('a studio refused for no free port leaves no lock nor session behind', async () => {
    const range = ports(1);
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(range.first, '127.0.0.1', resolve));
    const root = repo();
    await expect(start(root, { ports: range })).rejects.toThrow('no free port');
    expect(() => statSync(join(root, 'design', '.studio', 'lock'))).toThrow();
    expect(() => statSync(join(root, 'design', '.studio', 'session.json'))).toThrow();
    blocker.close();
  });

  test('a second studio in the same checkout is refused with the first one URL', async () => {
    const root = repo();
    const isStudio = async (pid: number) => pid === process.pid;
    const first = await start(root, { isStudio });
    await expect(start(root, { isStudio, pid: 424242 })).rejects.toThrow(first.url);
  });

  test('a stale lock, whose pid is alive but not a studio, is taken over', async () => {
    const root = repo();
    const first = await start(root);
    // The lock names a process that is alive; studio's own check says it is not a studio.
    const second = await start(root, { ports: ports(), pid: 424243 });
    expect(second.port).not.toBe(first.port);
  });

  test('a studio that finds the lock is not its own after it listens exits', async () => {
    const root = repo();
    let lost = false;
    const studio = await start(root, {
      lockCheckMs: 30,
      onLockLost: () => {
        lost = true;
      },
    });
    const { writeFileSync } = await import('node:fs');
    const lock = join(root, 'design', '.studio', 'lock');
    const { unlinkSync } = await import('node:fs');
    unlinkSync(lock);
    writeFileSync(lock, '999999\n');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(lost).toBe(true);
    expect((await http(studio.port, { path: '/' }).catch(() => ({ status: 0 }))).status).toBe(0);
  });

  test('notifies the owner of lock loss even if a service fails to close', async () => {
    const root = repo();
    const onLockLost = vi.fn();
    // Close explicitly below since cleanup would rethrow the injected failure.
    const studio = await startStudio({
      root,
      mode: 'inbox',
      agent: false,
      entry: '/nowhere/studio/bin.js',
      ports: ports(),
      lockCheckMs: 20,
      onLockLost,
    });
    const failure = new Error('injected close failure');
    const closeBridge = studio.bridge.close.bind(studio.bridge);
    const close = vi.spyOn(studio.bridge, 'close').mockImplementation(async () => {
      await closeBridge();
      throw failure;
    });
    try {
      const lock = join(root, 'design', '.studio', 'lock');
      rmSync(lock);
      writeFileSync(lock, '999999\n');
      await expect.poll(() => onLockLost.mock.calls.length).toBe(1);
      expect((await http(studio.port, {}).catch(() => ({ status: 0 }))).status).toBe(0);
    } finally {
      await expect(studio.close()).rejects.toBe(failure);
      close.mockRestore();
    }
  });
});
