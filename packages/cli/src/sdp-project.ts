import { closeSync, constants, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  callStudio,
  designChanges,
  isStudioProcess,
  openLog,
  type Session,
  studioDirOf,
} from '@studio/server';
import type { Io } from './commands.js';
import { changedFiles } from './design-dir.js';
import { SdpError } from './sdp-error.js';
import { liveStatus } from './sdp-schemas.js';
import { entryOf, isDirectory, liveSession } from './studio-session.js';

export function readText(path: string): string {
  const fd = openLog(path, constants.O_RDONLY);
  try {
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

export function readIfPresent(path: string): string | undefined {
  try {
    return readText(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export function featureDir(root: string, feature: string): string {
  return join(root, 'design', 'pages', feature);
}

export function requireFeature(root: string, feature: string): string {
  const dir = featureDir(root, feature);
  if (
    !isDirectory(join(root, 'design')) ||
    !isDirectory(join(root, 'design', 'pages')) ||
    !isDirectory(dir)
  ) {
    throw new SdpError('unknown-feature', `unknown feature ${feature}`);
  }
  return dir;
}

export async function changedDesign(root: string): Promise<string[]> {
  const changes = changedFiles(root);
  if (changes) return [...changes.present, ...changes.removed].sort();
  // An unborn repository has no commit to compare against.
  const result = await designChanges(root, { includeStudio: true });
  if (!result.ok) throw new SdpError('studio-failed', result.error.message);
  return result.value;
}

export function captureIo({ stdin: _stdin, stdoutStream: _stdoutStream, ...io }: Io, cwd: string) {
  let stdout = '';
  let stderr = '';
  return {
    io: {
      ...io,
      cwd,
      stdout: (data: string) => {
        stdout += data;
      },
      stderr: (data: string) => {
        stderr += data;
      },
    },
    stdout: () => stdout,
    stderr: () => stderr,
  };
}

export async function discoverStudio(root: string, io: Io) {
  const dir = studioDirOf(root);
  if (!isDirectory(join(root, 'design')) || !isDirectory(dir)) return;
  const pid = Number(readIfPresent(join(dir, 'lock'))?.trim());
  if (!Number.isSafeInteger(pid) || pid <= 0) return;
  const entry = entryOf(io.up ?? {});
  if (!(await isStudioProcess(pid, entry))) return;
  const session = await liveSession(dir, entry);
  return { pid, session: session?.pid === pid ? session : undefined };
}

export async function fetchStatus(
  session: Session,
  feature: string,
  signal = AbortSignal.timeout(10_000),
) {
  const result = await callStudio(
    session,
    `/sdp/status?feature=${encodeURIComponent(feature)}`,
    undefined,
    signal,
  );
  if (!result.ok) throw new SdpError('studio-failed', result.error.message);
  return liveStatus.parse(result.value);
}
