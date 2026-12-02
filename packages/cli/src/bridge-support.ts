import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type RunningStudio, type StartOptions, startStudio } from '@studio/server';

/** The built entry script: `tsc -b` has run before the tests. */
export const BIN = fileURLToPath(new URL('../dist/bin.js', import.meta.url));

const made: string[] = [];
const running: RunningStudio[] = [];
// Below the ephemeral ports, which a busy machine hands out to other programs.
let nextBase = 21000 + Math.floor(Math.random() * 400) * 20;

/** A git repository holding a minimal `design/`. */
export function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'studio-bridge-'));
  made.push(dir);
  execFileSync('git', ['init', '-q'], { cwd: dir });
  mkdirSync(join(dir, 'design'));
  writeFileSync(join(dir, 'design', 'studio.json'), '{"product":"Acme"}\n');
  writeFileSync(join(dir, 'design', '.gitignore'), '/.studio/\n');
  return dir;
}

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
    entry: BIN,
    ports: ports(),
    pingDelayMs: 50,
    ...options,
  });
  running.push(studio);
  return studio;
}

export async function cleanup(): Promise<void> {
  for (const s of running.splice(0)) await s.close();
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
}

/** What the page does: a JSON POST with the cookie and the studio's Origin. */
export function pagePost(studio: RunningStudio, path: string, body: unknown): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: studio.port,
        path,
        method: 'POST',
        agent: false,
        headers: {
          host: `127.0.0.1:${studio.port}`,
          origin: `http://127.0.0.1:${studio.port}`,
          cookie: `studio_${studio.port}=${studio.token}`,
          'content-type': 'application/json',
        },
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
      },
    );
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}
