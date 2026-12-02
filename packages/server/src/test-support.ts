import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type RunningStudio, type StartOptions, startStudio } from './studio.js';

const made: string[] = [];
const running: RunningStudio[] = [];

/** A git repository holding an empty `design/`. */
export function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'studio-server-'));
  made.push(dir);
  execFileSync('git', ['init', '-q'], { cwd: dir });
  // Studio's Git subprocesses also need an identity when they commit in these repositories.
  git(dir, 'config', '--local', 'user.name', 'Studio Test');
  git(dir, 'config', '--local', 'user.email', 'studio@example.invalid');
  mkdirSync(join(dir, 'design'));
  writeFileSync(join(dir, 'design', 'studio.json'), '{"product":"Acme"}\n');
  return dir;
}

export function git(root: string, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=Studio Test', '-c', 'user.email=studio@example.invalid', ...args],
    { cwd: root, encoding: 'utf8' },
  ).trim();
}

/** Git operations in iteration tests always target a disposable repository. */
export function iterationRepo(unborn = false): string {
  const root = repo();
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/iteration-test');
  writeFileSync(join(root, 'design', '.gitignore'), '.studio/\nignored/\n');
  writeFileSync(join(root, 'design', 'keep.txt'), 'baseline\n');
  writeFileSync(join(root, 'outside.txt'), 'outside baseline\n');
  if (!unborn) {
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'initial');
  }
  return root;
}

/** A directory holding a page, for the static routes. */
export function webDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'studio-web-'));
  made.push(dir);
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>studio page</title>');
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'assets', 'app.js'), 'console.log(1)');
  return dir;
}

// Below the ephemeral ports (32768 and up), which a busy machine hands out to other programs.
let nextBase = 20000 + Math.floor(Math.random() * 400) * 20;

/** A free-looking range of ports for one studio, away from the real 4600-4619. */
export function ports(size = 4): { first: number; last: number } {
  const first = nextBase;
  nextBase += 20;
  return { first, last: first + size - 1 };
}

export async function start(root: string, options: Partial<StartOptions> = {}) {
  const studio = await startStudio({
    root,
    mode: 'channel',
    agent: true,
    entry: '/nowhere/studio/bin.js',
    webDir: webDir(),
    ports: ports(),
    isStudio: async () => false,
    pingDelayMs: 20,
    ...options,
  });
  running.push(studio);
  return studio;
}

export async function cleanup(): Promise<void> {
  for (const s of running.splice(0)) await s.close();
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
}

export interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

/** A raw request, so that `Host`, `Origin` and the cookie are exactly what the test says. */
export function http(
  port: number,
  options: { method?: string; path?: string; headers?: Record<string, string>; body?: string },
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method: options.method ?? 'GET',
        path: options.path ?? '/',
        agent: false, // a connection each: the server may close one after an unread body
        headers: { host: `127.0.0.1:${port}`, ...options.headers },
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on('error', reject);
    req.end(options.body);
  });
}

/** The headers of the page after the cookie exchange. */
export const owner = (studio: RunningStudio) => ({
  cookie: `studio_${studio.port}=${studio.token}`,
  origin: `http://127.0.0.1:${studio.port}`,
  'content-type': 'application/json',
});

export const agent = (studio: RunningStudio) => ({
  authorization: `Bearer ${studio.token}`,
  'content-type': 'application/json',
});

export interface Sse {
  messages: { event: string; data: unknown }[];
  /** Resolves with the first message from `from` on that matches. */
  wait(
    match: (m: { event: string; data: unknown }) => boolean,
    ms?: number,
  ): Promise<{ event: string; data: unknown }>;
  close(): void;
  closed: Promise<void>;
}

/** Opens a server-sent events response and collects its messages. */
export function sse(port: number, path: string, headers: Record<string, string>): Promise<Sse> {
  return new Promise((resolve, reject) => {
    const messages: Sse['messages'] = [];
    const listeners = new Set<() => void>();
    let closeIt: () => void = () => undefined;
    const closed = new Promise<void>((done) => {
      const req = request(
        {
          host: '127.0.0.1',
          port,
          path,
          headers: { host: `127.0.0.1:${port}`, ...headers },
          agent: false,
        },
        (res) => {
          if (res.statusCode !== 200) return reject(new Error(`stream answered ${res.statusCode}`));
          let buffer = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            buffer += chunk;
            for (let end = buffer.indexOf('\n\n'); end >= 0; end = buffer.indexOf('\n\n')) {
              const block = buffer.slice(0, end);
              buffer = buffer.slice(end + 2);
              const event = /^event: (.*)$/m.exec(block)?.[1];
              const data = /^data: (.*)$/m.exec(block)?.[1];
              if (event !== undefined && data !== undefined) {
                messages.push({ event, data: JSON.parse(data) });
                for (const l of listeners) l();
              }
            }
          });
          res.on('close', () => done());
          res.on('error', () => done());
          resolve({
            messages,
            closed,
            close: () => req.destroy(),
            wait: (match, ms = 3000) =>
              new Promise((ok, fail) => {
                const check = () => {
                  const found = messages.find(match);
                  if (found) {
                    listeners.delete(check);
                    clearTimeout(timer);
                    ok(found);
                  }
                };
                const timer = setTimeout(() => {
                  listeners.delete(check);
                  fail(new Error(`no matching message in ${ms} ms: ${JSON.stringify(messages)}`));
                }, ms);
                listeners.add(check);
                check();
              }),
          });
        },
      );
      closeIt = () => req.destroy();
      req.on('error', (error) => {
        done();
        reject(error);
      });
      req.end();
    });
    void closeIt;
  });
}

export const postJson = (
  port: number,
  path: string,
  headers: Record<string, string>,
  body: unknown,
) => http(port, { method: 'POST', path, headers, body: JSON.stringify(body) });
