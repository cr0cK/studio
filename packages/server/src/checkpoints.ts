import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { join } from 'node:path';
import { ApiError, fields, object, text } from './arguments.js';

export type CheckpointStep = 'IA' | 'Direction';
export interface Artifact {
  label: string;
  path: string;
}
export type CheckpointAnswer =
  | { action: 'accept'; comment?: string }
  | { action: 'choose'; choice: number }
  | { action: 'refuse'; comment: string };
export interface Checkpoint {
  id: number;
  at: string;
  step: CheckpointStep;
  artifacts: Artifact[];
  answer?: CheckpointAnswer & { at: string };
}

const MAX_ARTIFACT_BYTES = 16 * 1024 * 1024;
const directionPath = /^design\/\.render\/direction-([1-9]\d*)\//;

export function directionNumber(path: string): number | undefined {
  const match = directionPath.exec(path);
  const number = Number(match?.[1]);
  return Number.isSafeInteger(number) ? number : undefined;
}

function openArtifact(root: string, path: string): number {
  const parts = path.split('/');
  if (
    parts.length < 2 ||
    parts[0] !== 'design' ||
    parts[1]?.toLowerCase() === '.studio' ||
    parts.some(
      (part) =>
        part === '' ||
        part === '.' ||
        part === '..' ||
        part.includes('\\') ||
        Array.from(part).some((char) => char.charCodeAt(0) < 32),
    )
  )
    throw new Error('expected a file path under design/');
  let file = realpathSync(root);
  for (const [i, part] of parts.entries()) {
    file = join(file, part);
    const stat = lstatSync(file);
    if (i === parts.length - 1 ? !stat.isFile() : !stat.isDirectory()) {
      throw new Error('expected a regular file with no symlinks');
    }
  }
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    const entry = lstatSync(file);
    if (
      !stat.isFile() ||
      stat.size > MAX_ARTIFACT_BYTES ||
      realpathSync(file) !== file ||
      stat.dev !== entry.dev ||
      stat.ino !== entry.ino
    ) {
      throw new Error('expected a regular file of at most 16 MiB with no symlinks');
    }
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

export function artifacts(root: string, step: CheckpointStep, value: unknown): Artifact[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 12) {
    throw new ApiError('invalid-argument', 'artifacts must contain from 1 to 12 files');
  }
  const directions = new Set<number>();
  return value.map((item) => {
    const entry = object(item, 'artifact');
    fields(entry, ['label', 'path']);
    const label = text(entry.label, 'artifact label', 256);
    const path = text(entry.path, 'artifact path', 4096);
    if (step === 'Direction') {
      const direction = directionNumber(path);
      if (direction === undefined || directions.has(direction)) {
        throw new ApiError(
          'invalid-argument',
          'provide one file in design/.render/direction-<n>/ per direction',
        );
      }
      directions.add(direction);
    }
    try {
      closeSync(openArtifact(root, path));
    } catch (error) {
      throw new ApiError('invalid-artifact', `cannot open ${path}: ${String(error)}`);
    }
    return { label, path };
  });
}

export function artifactExists(root: string, path: string): boolean {
  try {
    closeSync(openArtifact(root, path));
    return true;
  } catch {
    return false;
  }
}

/** Re-resolve the file at read time. An artifact may have been removed or replaced since publication. */
export function readArtifact(root: string, path: string): Buffer {
  const fd = openArtifact(root, path);
  try {
    const size = fstatSync(fd).size;
    if (size > MAX_ARTIFACT_BYTES) throw new Error('artifact exceeds 16 MiB');
    const data = Buffer.alloc(size);
    let offset = 0;
    while (offset < data.length) {
      const count = readSync(fd, data, offset, data.length - offset, null);
      if (count === 0) break;
      offset += count;
    }
    return data.subarray(0, offset);
  } finally {
    closeSync(fd);
  }
}
