import { lstatSync, mkdirSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { loadModel } from '@studio/core';
import {
  callStudio,
  commitDesignFile,
  commitDesignPaths,
  ensureGitignore,
  gitDirectory,
  readDesignFiles,
  type Session,
  serverUrl,
  withStudioIgnoreLines,
} from '@studio/server';
import type { z } from 'zod';
import { acquireLock, ExportRefused } from './bundle-dir.js';
import { EXIT, type Io, runInit } from './commands.js';
import { resolveCommit } from './design-dir.js';
import { SdpError } from './sdp-error.js';
import { specPath } from './sdp-paths.js';
import { captureIo, discoverStudio, featureDir, fetchStatus, readText } from './sdp-project.js';
import { type openInput, openOutput } from './sdp-schemas.js';
import { runUp } from './up.js';

const NO_AGENT = 'studio runs without an art director: stop it and call open again';
const HELLO_TIMEOUT = 120_000;
const DESIGN_IGNORE = 'design/.gitignore';
const DESIGN_PREPARE_TIMEOUT = 30_000;

function normalizeCode(raw: string): string {
  const code = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!/^[A-Z][A-Z0-9]{1,7}$/.test(code)) {
    throw new SdpError(
      'invalid-input',
      'code must normalize to 2–8 letters or digits, starting with a letter',
    );
  }
  return code;
}

function codeFromSpec(path: string): string {
  const text = readText(path);
  const frontMatter = /^\uFEFF?---[^\S\r\n]*\r?\n([\s\S]*?)^---[^\S\r\n]*$/m.exec(text);
  // Only a front matter block at the start has authority over the file name.
  const field = frontMatter?.index === 0 && /^code:[^\S\r\n]*(.*)$/m.exec(frontMatter[1] ?? '');
  if (!field) return normalizeCode(basename(path, extname(path)));
  const value = /^(?:"([^"]*)"|'([^']*)'|([^#]*?))(?:\s*#.*)?\s*$/.exec(field[1] ?? '');
  return normalizeCode(value?.[1] ?? value?.[2] ?? value?.[3] ?? '');
}

async function commit(root: string, paths: string[], summary: string): Promise<void> {
  const result = await commitDesignPaths(root, paths, summary);
  if (!result.ok) throw new SdpError('studio-failed', result.error.message);
}

async function lockDesignPreparation(root: string, signal: AbortSignal): Promise<() => void> {
  const path = join(await gitDirectory(root, { signal }), 'studio-sdp-open.lock');
  const deadline = Date.now() + DESIGN_PREPARE_TIMEOUT;
  for (;;) {
    signal.throwIfAborted();
    try {
      return acquireLock(path);
    } catch (error) {
      if (!(error instanceof ExportRefused) || error.kind !== 'busy') throw error;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      const takeover = `${path}.takeover`;
      const blocker = lstatSync(takeover, { throwIfNoEntry: false }) ? takeover : path;
      throw new SdpError('studio-failed', `timed out waiting for ${blocker}`);
    }
    await delay(Math.min(100, remaining), undefined, { signal });
  }
}

async function prepareDesign(root: string, io: Io, iterationOpen: boolean) {
  const design = lstatSync(join(root, 'design'), { throwIfNoEntry: false });
  if (!design) {
    const captured = captureIo(io, root);
    if (runInit([], captured.io) !== EXIT.ok) {
      throw new SdpError('studio-failed', captured.stderr().trim());
    }
    ensureGitignore(root);
    await commit(root, ['design/'], 'init');
    return;
  }
  if (!design.isDirectory()) throw new SdpError('invalid-model', 'design/ is not a directory');
  const loaded = loadModel(readDesignFiles(root));
  if (loaded.fatal) throw new SdpError('invalid-model', loaded.fatal.message);
  const errors = loaded.findings.filter((finding) => finding.severity === 'error');
  if (errors.length > 0)
    throw new SdpError('invalid-model', 'the design model has schema errors', errors);

  const ignore = lstatSync(join(root, DESIGN_IGNORE), { throwIfNoEntry: false });
  if (ignore && !ignore.isFile())
    throw new SdpError('studio-failed', `${DESIGN_IGNORE} is not a regular file`);

  // Accept checks the design tree in HEAD against the iteration's baseline.
  if (iterationOpen) return;

  const result = await commitDesignFile(root, DESIGN_IGNORE, 'ignore studio files', (contents) => {
    const updated = withStudioIgnoreLines(contents);
    // The working copy may contain owner edits or lines already added by studio up.
    if (updated !== contents) ensureGitignore(root);
    return updated;
  });
  if (!result.ok) throw new SdpError('studio-failed', result.error.message);
}

async function findStudio(root: string, io: Io, signal: AbortSignal) {
  let studio = await discoverStudio(root, io);
  const deadline = Date.now() + 30_000;
  while (studio && !studio.session) {
    const remaining = deadline - Date.now();
    if (remaining <= 0)
      throw new SdpError('studio-failed', 'studio did not publish its session in 30 s');
    await delay(Math.min(100, remaining), undefined, { signal });
    studio = await discoverStudio(root, io);
  }
  return studio?.session;
}

async function waitForAgent(session: Session, feature: string, signal: AbortSignal) {
  const deadline = AbortSignal.timeout(HELLO_TIMEOUT);
  const waiting = AbortSignal.any([signal, deadline]);
  try {
    for (;;) {
      const status = await fetchStatus(
        session,
        feature,
        AbortSignal.any([waiting, AbortSignal.timeout(10_000)]),
      );
      if (!status.starting) {
        if (status.agent === 'none' || status.agent === 'ended')
          throw new SdpError('studio-failed', NO_AGENT);
        return status.iteration;
      }
      await delay(250, undefined, { signal: waiting });
    }
  } catch (error) {
    if (deadline.aborted)
      throw new SdpError('studio-failed', 'the art director did not answer in 120 s');
    throw error;
  }
}

function makeFeature(root: string, feature: string): void {
  for (const dir of [join(root, 'design', 'pages'), featureDir(root, feature)]) {
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory())
      throw new SdpError('studio-failed', `${dir} is not a directory`);
    if (!stat) mkdirSync(dir, { recursive: true });
  }
}

export async function openFeature(
  root: string,
  input: z.infer<typeof openInput>,
  io: Io,
  signal: AbortSignal,
) {
  const { feature, spec } = input;
  const explicit = input.code === undefined ? undefined : normalizeCode(input.code);
  const path = specPath(root, io.cwd, spec);
  const code = explicit ?? codeFromSpec(path.absolute);
  if (!resolveCommit(root, 'HEAD')) throw new SdpError('no-commit', 'the repository has no commit');
  let session = await findStudio(root, io, signal);
  signal.throwIfAborted();
  const iteration = session ? await waitForAgent(session, feature, signal) : null;
  signal.throwIfAborted();
  // Init creates design/ before committing it. Hold the lock across both, including the first
  // existence check, so a second open sees the complete model and commit together.
  const release = await lockDesignPreparation(root, signal);
  try {
    await prepareDesign(root, io, iteration !== null);
  } finally {
    release();
  }
  signal.throwIfAborted();
  makeFeature(root, feature);
  if (!session) {
    const captured = captureIo(io, root);
    const failure = await runUp(['--detach'], captured.io, signal).then(
      (exit) => (exit === EXIT.ok ? undefined : captured.stderr().trim()),
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    signal.throwIfAborted();
    session = await findStudio(root, io, signal);
    if (!session) {
      // A concurrent startup can cause up's refusal to include the owner's URL.
      const message = (failure ?? 'the detached studio has no live session').replace(
        /\?t=[^\s&]+/g,
        '?t=[redacted]',
      );
      throw new SdpError('studio-failed', message);
    }
    await waitForAgent(session, feature, signal);
  }
  signal.throwIfAborted();
  const reply = await callStudio(
    session,
    '/sdp/open',
    { feature, spec: path.name, code },
    AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  );
  if (!reply.ok) {
    throw new SdpError(
      'studio-failed',
      reply.error.code === 'no-agent' ? NO_AGENT : reply.error.message,
    );
  }
  const result = openOutput.pick({ active: true, queuedBehind: true }).parse(reply.value);
  return { url: serverUrl(session.port), feature, ...result };
}
