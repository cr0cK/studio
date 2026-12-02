import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { resolveDestination } from './bundle-dir.js';
import { SdpError } from './sdp-error.js';

function inRoot(root: string, path: string): string {
  const name = relative(realpathSync(root), path);
  if (name === '..' || name.startsWith(`..${sep}`) || isAbsolute(name)) {
    throw new Error('the path is outside the product repository');
  }
  return name;
}

export function specPath(root: string, cwd: string, spec: string) {
  try {
    if (spec.split(sep).includes('..')) throw new Error('the path contains ..');
    const absolute = realpathSync(resolve(cwd, spec));
    const name = inRoot(root, absolute);
    if (!statSync(absolute).isFile()) throw new Error('the spec is not a regular file');
    return { absolute, name };
  } catch (error) {
    throw new SdpError('invalid-path', `spec: ${(error as Error).message}`);
  }
}

export function outputPath(root: string, out: string) {
  try {
    const absolute = resolveDestination(resolve(root, out));
    const name = inRoot(root, absolute);
    return { absolute, name };
  } catch (error) {
    throw new SdpError('invalid-path', `out: ${(error as Error).message}`);
  }
}
