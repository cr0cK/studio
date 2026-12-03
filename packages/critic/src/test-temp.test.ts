import { existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { isolateTempDir } from './test-temp.js';

const tempEnv = () => [process.env.TMPDIR, process.env.TMP, process.env.TEMP];

test('temp isolation restores the environment and removes leftover files', ({ onTestFinished }) => {
  const sharedDir = tmpdir();
  vi.stubEnv('TMP', sharedDir);
  vi.stubEnv('TEMP', undefined);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const previous = tempEnv();
  const cleanup = isolateTempDir();
  const dir = tmpdir();
  try {
    expect(dir).not.toBe(sharedDir);
    expect(tempEnv()).toEqual([dir, dir, dir]);
    writeFileSync(join(dir, 'leftover'), '');
  } finally {
    cleanup();
  }
  expect(tempEnv()).toEqual(previous);
  expect(existsSync(dir)).toBe(false);
});
