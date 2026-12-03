import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The ports `studio up` tries, in order (LIV §1). */
export const PORT_FIRST = 4600;
export const PORT_LAST = 4619;

/** The studio server's URL, with the session token when given. */
export function serverUrl(port: number, token?: string): string {
  return `http://127.0.0.1:${port}/${token === undefined ? '' : `?t=${token}`}`;
}

/** `design/.studio/` of a product repository. */
export function studioDirOf(root: string): string {
  return join(root, 'design', '.studio');
}

/** What `design/.studio/session.json` holds (LIV §1). */
export interface Session {
  port: number;
  token: string;
  pid: number;
  mode?: 'detached';
  pgid?: number;
  agentPgid?: number;
  sessionId?: string | null;
}

/** Writes `session.json` with mode 0600, whole or not at all. */
export function writeSession(studioDir: string, session: Session): void {
  const path = join(studioDir, 'session.json');
  const temp = `${path}.${process.pid}.tmp`;
  rmSync(temp, { force: true }); // a link planted at the name is removed, never written through
  writeFileSync(temp, `${JSON.stringify(session)}\n`, { mode: 0o600, flag: 'wx' });
  renameSync(temp, path);
}

export function removeSession(studioDir: string, pid: number): void {
  try {
    const held = readSession(studioDir);
    // Never remove the file of a studio that took over.
    if (held?.pid === pid) rmSync(join(studioDir, 'session.json'), { force: true });
  } catch {
    // nothing to remove
  }
}

/** The session of a running studio, or undefined when there is no valid `session.json`. */
export function readSession(studioDir: string): Session | undefined {
  try {
    const parsed = JSON.parse(
      readFileSync(join(studioDir, 'session.json'), 'utf8'),
    ) as Partial<Session>;
    if (
      Number.isInteger(parsed.port) &&
      typeof parsed.token === 'string' &&
      parsed.token !== '' &&
      Number.isInteger(parsed.pid)
    ) {
      return parsed as Session;
    }
  } catch {
    // missing or not JSON
  }
  return undefined;
}

/** Whether a process with this pid exists. */
export function sessionAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}
