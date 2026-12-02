import { lstatSync, mkdirSync, rmSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import {
  checkModel,
  type Finding,
  hasErrors,
  initFiles,
  loadModel,
  renderFixtureFile,
  renderIA,
  withoutDerivedSets,
} from '@studio/core';
import {
  findDesignRoot,
  inGitRepository,
  readDesignFiles,
  readSeedFiles,
  writeFileReplacing,
} from './design-dir.js';

export interface Io {
  cwd: string;
  /** Where the seed catalog is read from; the one of `packages/core/seed/` by default. */
  seedDir?: string;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

/** Exit codes: 0 done, 1 the model has errors, 2 studio could not run. */
export const EXIT = { ok: 0, errors: 1, cannotRun: 2 } as const;

function cannotRun(io: Io, message: string): number {
  io.stderr(`studio: ${message}\n`);
  return EXIT.cannotRun;
}

/** The design root, or the reason the command cannot run. */
function locate(io: Io): { root: string } | { error: string } {
  const root = findDesignRoot(io.cwd);
  if (!root) return { error: 'no design/ found; run studio init' };
  // The working directory itself, not only the model's: inside .git there is no work tree.
  if (!inGitRepository(io.cwd) || !inGitRepository(root)) return { error: 'not a git repository' };
  return { root };
}

export function formatFinding(f: Finding): string {
  const where =
    f.pointer !== undefined
      ? `${f.file}#${f.pointer}`
      : f.line !== undefined
        ? `${f.file}:${f.line}`
        : f.file;
  const scope = [f.page, f.state].filter(Boolean).join(' ');
  return `${f.severity.padEnd(7)} ${f.check.padEnd(20)} ${where}${scope ? ` (${scope})` : ''}  ${f.message}`;
}

function summary(findings: readonly Finding[]): string {
  const errors = findings.filter((f) => f.severity === 'error').length;
  const warnings = findings.length - errors;
  if (findings.length === 0) return 'no findings\n';
  return `${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}\n`;
}

/** `studio check [<page>...] [--json]`: the model checks, without rendering. */
export function runCheck(args: string[], io: Io): number {
  const pages: string[] = [];
  let json = false;
  for (const arg of args) {
    if (arg === '--json') json = true;
    else if (arg.startsWith('-')) return cannotRun(io, `unknown option ${arg}`);
    else pages.push(arg);
  }
  const where = locate(io);
  if ('error' in where) return cannotRun(io, where.error);
  const result = checkModel(readDesignFiles(where.root), {
    pages: pages.length > 0 ? pages : undefined,
  });
  if (result.fatal) return cannotRun(io, result.fatal.message);
  if (json) io.stdout(`${JSON.stringify(result.findings, null, 2)}\n`);
  else {
    for (const f of result.findings) io.stdout(`${formatFinding(f)}\n`);
    io.stdout(summary(result.findings));
  }
  return hasErrors(result.findings) ? EXIT.errors : EXIT.ok;
}

/** `studio ia`: rewrites `design/IA.md` from the model. */
export function runIa(args: string[], io: Io): number {
  if (args.length > 0) return cannotRun(io, `ia takes no argument, got ${args[0]}`);
  const where = locate(io);
  if ('error' in where) return cannotRun(io, where.error);
  const { model, findings, fatal } = loadModel(readDesignFiles(where.root));
  if (fatal) return cannotRun(io, fatal.message);
  if (hasErrors(findings)) {
    for (const f of findings) io.stdout(`${formatFinding(f)}\n`);
    io.stderr('studio: the model does not load; fix it before generating design/IA.md\n');
    return EXIT.errors;
  }
  writeFileReplacing(join(where.root, 'design', 'IA.md'), renderIA(model));
  io.stdout('wrote design/IA.md\n');
  return EXIT.ok;
}

/** `studio init`: writes `design/` from the seed catalog, at `stage: ia`. */
export function runInit(args: string[], io: Io): number {
  const [arg] = args;
  if (arg !== undefined) {
    if (arg === '--extract' || arg.startsWith('--extract=')) {
      return cannotRun(
        io,
        'init --extract arrives with the extraction plan; run studio init alone',
      );
    }
    return cannotRun(
      io,
      arg.startsWith('-') ? `unknown option ${arg}` : `unexpected argument ${arg}`,
    );
  }
  const dir = resolve(io.cwd);
  if (!inGitRepository(dir)) return cannotRun(io, 'not a git repository');
  const target = join(dir, 'design');
  const exists = (where: string) =>
    cannotRun(io, `${where} already exists; init never overwrites a model or shadows one`);
  // A design/ here, even a link or a file, or one of a parent in this work tree, is a model already.
  try {
    lstatSync(target);
    return exists('design/');
  } catch {
    // nothing at design/, not even a dangling link: init goes on
  }
  const parent = findDesignRoot(dir);
  if (parent !== undefined) return exists(`${join(relative(dir, parent), 'design')}/`);
  // Read the seed before creating design/: a failure here leaves nothing behind.
  let files: Record<string, string>;
  try {
    files = initFiles(readSeedFiles(io.seedDir), basename(dir) || 'Product');
  } catch (error) {
    return cannotRun(io, `cannot read the seed catalog: ${(error as Error).message}`);
  }
  try {
    mkdirSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return exists('design/');
    throw error;
  }
  try {
    for (const path of Object.keys(files).sort()) {
      const full = join(dir, path);
      // Everything init writes is inside design/.
      if (relative(target, full).startsWith('..')) throw new Error(`${path} is outside design/`);
      mkdirSync(dirname(full), { recursive: true });
      writeFileReplacing(full, files[path] as string);
    }
  } catch (error) {
    rmSync(target, { recursive: true, force: true });
    throw error;
  }
  io.stdout(`wrote design/ (${Object.keys(files).length} files, stage ia)\n`);
  return EXIT.ok;
}

/** `studio fixtures`: rewrites the derived fixture sets of every entity (FND §2.4). */
export function runFixtures(args: string[], io: Io): number {
  if (args.length > 0) return cannotRun(io, `fixtures takes no argument, got ${args[0]}`);
  const where = locate(io);
  if ('error' in where) return cannotRun(io, where.error);
  // The derived sets are rewritten whole: only what is kept is read, and `typical` must be valid.
  const files = withoutDerivedSets(readDesignFiles(where.root));
  const { model, findings, fatal } = loadModel(files);
  if (fatal) return cannotRun(io, fatal.message);
  // What the derived sets depend on: the fixtures, and the entities' `ref`s they join through.
  const dependsOn = (f: Finding) =>
    f.severity === 'error' &&
    (f.check === 'fixture' ||
      (f.check === 'unknown-ref' &&
        f.file === 'design/entities.json' &&
        /^\/[^/]+\/fields\/[^/]+\/ref$/.test(f.pointer ?? '')));
  const invalid = hasErrors(findings) ? findings : checkModel(files).findings.filter(dependsOn);
  if (invalid.length > 0 || !model.entities) {
    for (const f of invalid) io.stdout(`${formatFinding(f)}\n`);
    io.stderr('studio: the fixtures do not load or check; fix them before deriving the sets\n');
    return EXIT.errors;
  }
  const writes: { path: string; text: string }[] = [];
  const problems: string[] = [];
  for (const [name, entity] of Object.entries(model.entities)) {
    const data = Object.hasOwn(model.data, name) ? model.data[name] : undefined;
    if (!data) continue; // reported above as a `fixture` finding
    const out = renderFixtureFile(entity, data.sets);
    if (out.ok) writes.push({ path: data.file, text: out.text });
    else problems.push(`${data.file}: ${out.message}`);
  }
  if (problems.length > 0) {
    for (const problem of problems) io.stderr(`studio: ${problem}\n`);
    return EXIT.errors;
  }
  for (const { path, text } of writes) writeFileReplacing(join(where.root, path), text);
  io.stdout(`rewrote ${writes.length} fixture file${writes.length === 1 ? '' : 's'}\n`);
  return EXIT.ok;
}
