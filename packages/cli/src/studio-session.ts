import { lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { isStudioProcess, readSession, type Session } from '@studio/server';
import type { UpSeams } from './up.js';

export const entryOf = (seams: UpSeams) => realpathSync(seams.entry ?? process.argv[1] ?? '');

export function isDirectory(path: string): boolean {
  try {
    return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOTDIR' || code === 'ENAMETOOLONG') return false;
    throw error;
  }
}

export async function liveSession(dir: string, entry: string): Promise<Session | undefined> {
  if (!isDirectory(dir)) return undefined;
  if (!lstatSync(join(dir, 'session.json'), { throwIfNoEntry: false })?.isFile()) return undefined;
  const session = readSession(dir);
  if (session && session.pid > 0 && (await isStudioProcess(session.pid, entry))) return session;
}
