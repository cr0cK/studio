import { lstatSync, mkdirSync, rmSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import {
  checkModel,
  type Finding,
  hasErrors,
  impactOf,
  impactOfFiles,
  initFiles,
  loadModel,
  type Model,
  type PageEntry,
  renderDebt,
  renderFixtureFile,
  renderIA,
  scanSources,
  stageAtLeast,
  withoutDerivedSets,
} from '@studio/core';
import * as realCritic from '@studio/critic';
import { readDesignFiles, readFonts } from '@studio/server';
import type { PublishHooks } from './bundle-dir.js';
import {
  changedFiles,
  findDesignRoot,
  inGitRepository,
  mainCheckoutRoot,
  readHeadFiles,
  readSeedFiles,
  readSources,
  writeFileReplacing,
  writeFilesReplacing,
} from './design-dir.js';

/** The critic's entry points, injectable so a test need not start Chromium. */
export type Critic = Pick<
  typeof realCritic,
  'runRenderChecks' | 'renderPictures' | 'renderReferences'
>;

export interface Io {
  cwd: string;
  /** The pipes `studio mcp` speaks MCP on; the process's own by default. */
  stdin?: import('node:stream').Readable;
  stdoutStream?: import('node:stream').Writable;
  /** Test seams of `studio up`. */
  up?: import('./up.js').UpSeams;
  /** Renders and render checks; the real critic by default. */
  critic?: Critic;
  /** Where the seed catalog is read from; the one of `packages/core/seed/` by default. */
  seedDir?: string;
  /** Test seam of `studio export`: runs between the two renames that publish a bundle. */
  exportHooks?: PublishHooks;
  /** Optional structured refusal for callers that embed studio export. */
  exportRefusal?: (refusal: import('./export.js').ExportRefusal) => void;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

/** Exit codes: 0 done, 1 the model has errors, 2 studio could not run. */
export const EXIT = { ok: 0, errors: 1, cannotRun: 2 } as const;

export function cannotRun(io: Io, message: string): number {
  io.stderr(`studio: ${message}\n`);
  return EXIT.cannotRun;
}

/** The design root, or the reason the command cannot run. */
export function locate(io: Io): { root: string } | { error: string } {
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

const RENDER_SKIPPED = realCritic.RENDER_CHECK_IDS;

/** The pages the render checks draw at a stage (FND §4.4), and whether the layout's page is drawn. */
function renderTargets(model: Model, only?: string[]): { pages: PageEntry[]; layout: boolean } {
  const stage = model.studio?.stage ?? 'pages';
  let pages: PageEntry[] = [];
  if (stage === 'pages') pages = model.pages;
  else if (stageAtLeast(stage, 'direction'))
    pages = model.pages.filter((p) => p.page.sample === true);
  if (only) pages = pages.filter((p) => only.includes(p.id));
  return { pages, layout: stage === 'layout' };
}

/** The pages `--changed` checks: those the changed files reach, read on the right model. */
function changedPages(root: string, model: Model): string[] | undefined {
  const changes = changedFiles(root);
  if (!changes) return undefined; // no HEAD: every file counts as changed
  const ids = new Set(impactOfFiles(model, changes.present));
  // A changed page that does not load is not in the model: keep it, so its schema findings stay.
  for (const file of changes.present) {
    const id = /^design\/pages\/[^/]+\/([^/]+)\.json$/.exec(file)?.[1];
    if (id !== undefined) ids.add(id);
  }
  if (changes.removed.length > 0) {
    const head = loadModel(readHeadFiles(root)).model;
    for (const id of impactOfFiles(head, changes.removed)) ids.add(id);
  }
  const existing = new Set([
    ...model.pages.map((p) => p.id),
    ...model.failed.pages.map((f) => /([^/]+)\.json$/.exec(f)?.[1] ?? f),
  ]);
  return [...ids].filter((id) => existing.has(id)).sort();
}

/**
 * The model checks, then the render checks, of a map of `design/…` paths to contents (FND §4):
 * what `studio check` and the gate of `studio export` run. `error` is why it could not run.
 */
export async function checkFiles(
  input: {
    files: Record<string, string>;
    fonts: Record<string, string>;
    /** Only these pages (and the shared files). */
    selected?: string[] | undefined;
    quick?: boolean;
  },
  io: Io,
): Promise<{ findings: Finding[]; model: Model } | { error: string }> {
  const { files, fonts, selected, quick } = input;
  const result = checkModel(files, { pages: selected });
  if (result.fatal) return { error: result.fatal.message };
  const findings = [...result.findings];
  const model = result.model as Model;
  const targets = renderTargets(model, selected);
  if (targets.pages.length > 0 || targets.layout) {
    // A page that failed its schema is not drawn, the others are; any other failed file is read by all.
    const failed = Object.entries(model.failed)
      .filter(([group]) => group !== 'pages')
      .flatMap(([, list]) => list);
    if (failed.length > 0) {
      // A file that failed its schema cannot be drawn: say which checks that skips.
      for (const id of RENDER_SKIPPED) {
        findings.push({
          check: id,
          severity: 'warning',
          file: failed[0] as string,
          message: `skipped: ${failed.join(', ')} failed its schema`,
        });
      }
    } else {
      try {
        findings.push(
          ...(await (io.critic ?? realCritic).runRenderChecks({
            model,
            files,
            fonts,
            pages: targets.pages,
            layout: targets.layout,
            withLayout: stageAtLeast(model.studio?.stage ?? 'pages', 'layout'),
            quick: quick === true,
          })),
        );
      } catch (error) {
        if (error instanceof realCritic.BrowserUnavailable) return { error: error.message };
        throw error;
      }
    }
  }
  return { findings, model };
}

/** `studio check [<page>...] [--changed] [--quick] [--json]` (FND §4). */
export async function runCheck(args: string[], io: Io): Promise<number> {
  const pages: string[] = [];
  let json = false;
  let changed = false;
  let quick = false;
  for (const arg of args) {
    if (arg === '--json') json = true;
    else if (arg === '--changed') changed = true;
    else if (arg === '--quick') quick = true;
    else if (arg.startsWith('-')) return cannotRun(io, `unknown option ${arg}`);
    else pages.push(arg);
  }
  const where = locate(io);
  if ('error' in where) return cannotRun(io, where.error);
  const files = readDesignFiles(where.root);
  let selected: string[] | undefined = pages.length > 0 ? pages : undefined;
  if (changed) {
    const loaded = loadModel(files);
    if (loaded.fatal) return cannotRun(io, loaded.fatal.message);
    const impacted = changedPages(where.root, loaded.model);
    if (impacted) selected = selected ? impacted.filter((id) => selected?.includes(id)) : impacted;
  }
  const checked = await checkFiles({ files, fonts: readFonts(where.root), selected, quick }, io);
  if ('error' in checked) return cannotRun(io, checked.error);
  const { findings } = checked;
  if (json) io.stdout(`${JSON.stringify(findings, null, 2)}\n`);
  else {
    for (const f of findings) io.stdout(`${formatFinding(f)}\n`);
    io.stdout(summary(findings));
  }
  return hasErrors(findings) ? EXIT.errors : EXIT.ok;
}

/** `studio render <page>[#<STATE>]` or `--all`, optionally with machine-readable output. */
export async function runRender(args: string[], io: Io): Promise<number> {
  let target: string | undefined;
  let all = false;
  let json = false;
  let viewport: string | undefined;
  let theme: 'light' | 'dark' | undefined;
  let out: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    const value = () => args[++i];
    if (arg === '--all') all = true;
    else if (arg === '--json') json = true;
    else if (arg === '--viewport') viewport = value();
    else if (arg === '--theme') {
      const t = value();
      if (t !== 'light' && t !== 'dark') return cannotRun(io, '--theme is light or dark');
      theme = t;
    } else if (arg === '--out') out = value();
    else if (arg.startsWith('-')) return cannotRun(io, `unknown option ${arg}`);
    else if (target === undefined) target = arg;
    else return cannotRun(io, `unexpected argument ${arg}`);
  }
  if (all === (target !== undefined)) {
    return cannotRun(io, 'render takes a page (<page>[#<STATE>]) or --all');
  }
  if (all && (viewport !== undefined || theme !== undefined)) {
    return cannotRun(io, '--all draws every viewport and theme');
  }
  if (
    (args.includes('--viewport') && viewport === undefined) ||
    (args.includes('--out') && out === undefined)
  ) {
    return cannotRun(io, 'an option is missing its value');
  }
  const where = locate(io);
  if ('error' in where) return cannotRun(io, where.error);
  const files = readDesignFiles(where.root);
  const { model, findings, fatal } = loadModel(files);
  if (fatal) return cannotRun(io, fatal.message);
  if (hasErrors(findings)) {
    for (const f of findings) (json ? io.stderr : io.stdout)(`${formatFinding(f)}\n`);
    io.stderr('studio: the model does not load; fix it before rendering\n');
    return EXIT.errors;
  }
  let targets: { page: PageEntry; stateIndex?: number }[];
  if (all) targets = model.pages.map((page) => ({ page }));
  else {
    const [pageId, stateId] = (target as string).split('#') as [string, string | undefined];
    const page = model.pages.find((p) => p.id === pageId);
    if (!page) return cannotRun(io, `no such page: ${pageId}`);
    if (stateId === undefined) targets = [{ page }];
    else {
      const stateIndex = page.page.states.findIndex((s) => s.id === stateId);
      if (stateIndex < 0) return cannotRun(io, `no state ${stateId} in page ${pageId}`);
      targets = [{ page, stateIndex }];
    }
  }
  if (
    viewport !== undefined &&
    !Object.hasOwn(model.studio?.viewports ?? {}, viewport) &&
    !(/^[1-9][0-9]*$/.test(viewport) && Number(viewport) <= 16384)
  ) {
    return cannotRun(io, `no such viewport: ${viewport}`);
  }
  const outDir = resolve(io.cwd, out ?? join(where.root, 'design', '.render'));
  try {
    const result = await (io.critic ?? realCritic).renderPictures({
      model,
      files,
      fonts: readFonts(where.root),
      targets,
      viewport,
      theme,
      outDir,
      withLayout: stageAtLeast(model.studio?.stage ?? 'pages', 'layout'),
      contactSheet: all,
    });
    if (json && !hasErrors(result.findings)) io.stdout(`${JSON.stringify(result.written)}\n`);
    else {
      for (const f of result.findings) (json ? io.stderr : io.stdout)(`${formatFinding(f)}\n`);
      if (!json) {
        io.stdout(`wrote ${result.written.length} files to ${relative(io.cwd, outDir) || '.'}\n`);
      }
    }
    return hasErrors(result.findings) ? EXIT.errors : EXIT.ok;
  } catch (error) {
    if (error instanceof realCritic.BrowserUnavailable) return cannotRun(io, error.message);
    throw error;
  }
}

/** `studio impact <target> [--json]`: the pages that use a target (FND §5). */
export function runImpact(args: string[], io: Io): number {
  let json = false;
  const targets: string[] = [];
  for (const arg of args) {
    if (arg === '--json') json = true;
    else if (arg.startsWith('-')) return cannotRun(io, `unknown option ${arg}`);
    else targets.push(arg);
  }
  if (targets.length !== 1) return cannotRun(io, 'impact takes one target');
  const where = locate(io);
  if ('error' in where) return cannotRun(io, where.error);
  const target = targets[0] as string;
  const files = readDesignFiles(where.root);
  const removed =
    target.startsWith('design/') &&
    !Object.hasOwn(files, target) &&
    changedFiles(where.root)?.removed.includes(target);
  const { model, fatal } = loadModel(removed ? readHeadFiles(where.root) : files);
  if (fatal) return cannotRun(io, fatal.message);
  const result = impactOf(model, target);
  if (result.kinds.length === 0) {
    return cannotRun(
      io,
      `unknown target ${target}: not a component, token, entity, archetype, pattern, layout or file of design/`,
    );
  }
  io.stdout(
    json ? `${JSON.stringify(result.pages)}\n` : result.pages.map((p) => `${p}\n`).join(''),
  );
  return EXIT.ok;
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

/** The scan of §6 over the given paths, as the files of `design/extract/`, and its summary. */
function extractFiles(
  paths: string[],
  cwd: string,
  base: string,
  skipDir: string,
): { files: Record<string, string>; summary: string; skipped: string[] } {
  const { files: sources, unread } = readSources(paths, cwd, base, skipDir);
  // readSources has already applied the scanner's path rules to the inputs and directory walks.
  const inventory = scanSources(sources, { filterDirs: false });
  inventory.skipped.push(...unread);
  inventory.skipped.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const count = Object.keys(sources).length;
  return {
    files: {
      'design/extract/inventory.json': `${JSON.stringify(inventory, null, 2)}\n`,
      'design/extract/debt.md': renderDebt(inventory),
    },
    summary: `extracted ${inventory.items.length} items from ${count} file${count === 1 ? '' : 's'} into design/extract/ (${inventory.skipped.length} skipped)\n`,
    skipped: inventory.skipped.map((s) => `skipped ${s.file}: ${s.reason}\n`),
  };
}

/** `studio init [--extract <path>...]`: writes `design/` from the seed catalog, at `stage: ia`. */
export function runInit(args: string[], io: Io): number {
  const extract: string[] = [];
  let extracting = false;
  for (const arg of args) {
    if (arg === '--extract') extracting = true;
    else if (arg.startsWith('--extract=')) {
      extracting = true;
      extract.push(arg.slice('--extract='.length));
    } else if (arg.startsWith('-')) return cannotRun(io, `unknown option ${arg}`);
    else if (extracting) extract.push(arg);
    else return cannotRun(io, `unexpected argument ${arg}`);
  }
  if (extracting && (extract.length === 0 || extract.includes(''))) {
    return cannotRun(io, '--extract takes the paths to scan');
  }
  const dir = resolve(io.cwd);
  const checkout = mainCheckoutRoot(dir);
  if (checkout === undefined) return cannotRun(io, 'not a git repository');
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
  // Read the seed and the sources before creating design/: a failure here leaves nothing behind.
  let files: Record<string, string>;
  try {
    files = initFiles(readSeedFiles(io.seedDir), basename(checkout) || 'Product');
  } catch (error) {
    return cannotRun(io, `cannot read the seed catalog: ${(error as Error).message}`);
  }
  let scan: ReturnType<typeof extractFiles> | undefined;
  if (extracting) {
    try {
      scan = extractFiles(extract, dir, dir, target);
    } catch (error) {
      return cannotRun(io, (error as Error).message);
    }
    files = { ...files, ...scan.files };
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
  const written = Object.keys(files).length - (scan ? Object.keys(scan.files).length : 0);
  io.stdout(`wrote design/ (${written} files, stage ia)\n`);
  if (scan) {
    for (const line of scan.skipped) io.stdout(line);
    io.stdout(scan.summary);
  }
  return EXIT.ok;
}

/** `studio extract <path>...`: scans again; writes only `design/extract/` (FND §5, §6). */
export function runExtract(args: string[], io: Io): number {
  const bad = args.find((a) => a.startsWith('-'));
  if (bad !== undefined) return cannotRun(io, `unknown option ${bad}`);
  if (args.length === 0) return cannotRun(io, 'extract takes the paths to scan');
  const where = locate(io);
  if ('error' in where) return cannotRun(io, where.error);
  const dir = join(where.root, 'design', 'extract');
  let scan: ReturnType<typeof extractFiles>;
  try {
    scan = extractFiles(args, resolve(io.cwd), where.root, join(where.root, 'design'));
  } catch (error) {
    return cannotRun(io, (error as Error).message);
  }
  // Checked after the scan, just before the writes: a link at design/extract would send them out of
  // the model, and a directory at a target would fail the second write after the first went through.
  try {
    mkdirSync(dir, { recursive: true });
    if (!lstatSync(dir).isDirectory()) return cannotRun(io, 'design/extract is not a directory');
    for (const path of Object.keys(scan.files)) {
      try {
        if (!lstatSync(join(where.root, path)).isFile()) {
          return cannotRun(io, `${path} exists and is not a file`);
        }
      } catch {
        // none yet
      }
    }
    writeFilesReplacing(
      Object.entries(scan.files).map(([path, text]) => [join(where.root, path), text]),
    );
  } catch (error) {
    return cannotRun(io, `cannot write design/extract: ${(error as Error).message}`);
  }
  for (const line of scan.skipped) io.stdout(line);
  io.stdout(scan.summary);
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
