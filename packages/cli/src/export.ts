import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildBundle,
  type Finding,
  hasErrors,
  loadModel,
  referencePlan,
  stageAtLeast,
} from '@studio/core';
import * as realCritic from '@studio/critic';
import { shellMeasures } from '@studio/renderer-web';
import { readDesignFiles, readFonts } from '@studio/server';
import {
  acquireLock,
  type BundleFiles,
  bundlePaths,
  checkDestination,
  checkDestinationContent,
  ExportRefused,
  publishBundle,
  removeLeftovers,
  resolveDestination,
  restoreInterrupted,
} from './bundle-dir.js';
import { type Critic, checkFiles, EXIT, formatFinding, type Io } from './commands.js';
import {
  changedFiles,
  extractDesignAt,
  findDesignRoot,
  ignoredFiles,
  inGitRepository,
  possiblyHiddenChanges,
  resolveCommit,
  writeFileReplacing,
} from './design-dir.js';

/** The viewport ids studio itself draws at (FND §3); an extra viewport may not reuse them. */
const STANDARD_VIEWPORTS = ['375', '768', '1280'];

const STUDIO_VERSION: string = (
  JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')) as {
    version: string;
  }
).version;

export interface ExportRefusal {
  kind: 'stage' | 'unknown-feature' | 'destination' | 'busy' | 'check-failed' | 'other';
  message: string;
  findings?: Finding[];
}

function refuse(io: Io, message: string, kind: ExportRefusal['kind'] = 'other'): number {
  io.exportRefusal?.({ kind, message });
  io.stderr(`studio: ${message}\n`);
  return EXIT.cannotRun;
}

function refuseFindings(io: Io, message: string, findings: Finding[]): number {
  io.exportRefusal?.({ kind: 'check-failed', message, findings });
  report(io, findings);
  io.stderr(`studio: ${message}\n`);
  return EXIT.errors;
}

/** The text of `HEAD`'s hash, or null in a repository with no commit. */
function headOf(root: string): string | null {
  return resolveCommit(root, 'HEAD') ?? null;
}

/** Whether `design/` differs from the recorded commit, before export writes anything. */
function isDirty(root: string, head: string | null): boolean {
  if (head === null) return true;
  const own = (f: string) =>
    f.startsWith('design/.export/') ||
    f.startsWith('design/.render/') ||
    f.startsWith('design/.studio/'); // a running studio's files (LIV)
  try {
    const changes = changedFiles(root, head);
    if (!changes) return true;
    // An ignored file (a font under an ignored `design/fonts/`) goes into the bundle but not the commit.
    const ignored = ignoredFiles(root);
    if (!ignored) return true;
    return (
      [...changes.present, ...changes.removed, ...ignored].some((f) => !own(f)) ||
      possiblyHiddenChanges(root, head).some((f) => !own(f))
    );
  } catch {
    return true; // Git could not establish that the work tree matches the commit.
  }
}

/** Adds `/.export/` to `design/.gitignore` when it is missing (HOF §1). */
function ignoreExports(root: string): void {
  const file = join(root, 'design', '.gitignore');
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    // no file yet
  }
  if (text.split('\n').some((line) => line.trim() === '/.export/')) return;
  writeFileReplacing(file, `${text === '' || text.endsWith('\n') ? text : `${text}\n`}/.export/\n`);
}

/** The extra viewports of `studio.json` whose name cannot be a file name, or reuses a standard one. */
function badViewportNames(files: Record<string, string>): string[] {
  try {
    const parsed = JSON.parse(files['design/studio.json'] ?? '') as { viewports?: unknown };
    const viewports = parsed.viewports;
    if (typeof viewports !== 'object' || viewports === null) return [];
    return Object.keys(viewports).filter(
      (name) => !/^[a-z0-9-]+$/.test(name) || STANDARD_VIEWPORTS.includes(name),
    );
  } catch {
    return [];
  }
}

interface Parsed {
  feature: string;
  out: string | undefined;
  commit: string | undefined;
}

function parseArgs(args: string[]): Parsed | string {
  let feature: string | undefined;
  let out: string | undefined;
  let commit: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === '--out' || arg === '--commit') {
      const value = args[++i];
      if (value === undefined || value === '') return `${arg} needs a value`;
      if (arg === '--out') out = value;
      else commit = value;
    } else if (arg.startsWith('-')) return `unknown option ${arg}`;
    else if (feature === undefined) feature = arg;
    else return `unexpected argument ${arg}`;
  }
  if (feature === undefined) return 'export takes a feature';
  return { feature, out, commit };
}

/** The pages of a feature, loaded or not: `design/pages/<feature>/<id>.json`. */
function featurePageIds(files: Record<string, string>, feature: string): string[] {
  const ids: string[] = [];
  for (const path of Object.keys(files)) {
    const m = /^design\/pages\/([^/]+)\/([^/]+)\.json$/.exec(path);
    if (m && m[1] === feature) ids.push(m[2] as string);
  }
  return ids.sort();
}

const report = (io: Io, findings: readonly Finding[]) => {
  for (const f of findings) io.stdout(`${formatFinding(f)}\n`);
};

/** `studio export <feature> [--out <dir>] [--commit <sha>]` (HOF §1). */
export async function runExport(args: string[], io: Io): Promise<number> {
  const parsed = parseArgs(args);
  if (typeof parsed === 'string') return refuse(io, parsed);
  const root = findDesignRoot(io.cwd);
  if (!root) return refuse(io, 'no design/ found; run studio init');
  if (!inGitRepository(io.cwd) || !inGitRepository(root)) return refuse(io, 'not a git repository');

  // What the bundle is made from: the work tree, or `design/` at a commit, extracted.
  let source = root;
  let head: string | null;
  let dirty: boolean;
  let cleanup = () => {};
  if (parsed.commit !== undefined) {
    const commit = resolveCommit(root, parsed.commit);
    if (commit === undefined) return refuse(io, `unknown commit ${parsed.commit}`);
    const temp = mkdtempSync(join(tmpdir(), 'studio-export-'));
    const remove = () => rmSync(temp, { recursive: true, force: true });
    const onSignal = () => {
      remove();
      // Another handler (the browser's) exits after its own cleanup; without one, exit here.
      if (process.listenerCount('SIGINT') <= 1) process.exit(130);
    };
    process.on('exit', remove);
    process.on('SIGINT', onSignal);
    cleanup = () => {
      process.off('exit', remove);
      process.off('SIGINT', onSignal);
      remove();
    };
    try {
      if (extractDesignAt(root, commit, temp) === 0) {
        cleanup();
        return refuse(io, `no design/ at ${parsed.commit}`);
      }
    } catch (error) {
      cleanup();
      return refuse(io, `cannot read ${parsed.commit}: ${(error as Error).message}`);
    }
    source = temp;
    head = commit;
    dirty = false;
  } else {
    head = headOf(root);
    dirty = isDirty(root, head);
  }
  try {
    return await exportFrom({ io, root, source, head, dirty, ...parsed });
  } catch (error) {
    if (error instanceof ExportRefused) return refuse(io, error.message, error.kind);
    return refuse(io, `export failed: ${(error as Error).message}`);
  } finally {
    cleanup();
  }
}

async function exportFrom(input: {
  io: Io;
  root: string;
  source: string;
  feature: string;
  head: string | null;
  dirty: boolean;
  out: string | undefined;
  commit: string | undefined;
}): Promise<number> {
  const { io, root, source, feature } = input;
  const files = readDesignFiles(source);
  // Read once: the gate and the bundle see the same bytes.
  const fonts = readFonts(source);
  const loaded = loadModel(files);
  if (loaded.fatal) return refuse(io, loaded.fatal.message);
  const stage = loaded.model.studio?.stage;
  if (stage !== undefined && !stageAtLeast(stage, 'pages')) {
    return refuse(io, `the model is at stage ${stage}; export needs stage pages`, 'stage');
  }
  const pageIds = featurePageIds(files, feature);
  if (pageIds.length === 0) return refuse(io, `unknown feature ${feature}`, 'unknown-feature');
  const badViewports = badViewportNames(files);
  if (badViewports.length > 0) {
    return refuse(
      io,
      `the extra viewport ${badViewports.join(', ')} cannot name files: use [a-z0-9-]+, and not 375, 768 or 1280`,
    );
  }

  const dest = resolveDestination(
    resolve(io.cwd, input.out ?? join(root, 'design', '.export', feature)),
  );
  checkDestination(dest, join(root, 'design'));

  // The gate: the full check of the feature's pages and the shared files.
  const checked = await checkFiles({ files, fonts, selected: pageIds, quick: false }, io);
  if ('error' in checked) return refuse(io, checked.error);
  if (hasErrors(checked.findings)) {
    return refuseFindings(io, `${feature} does not check; nothing was exported`, checked.findings);
  }
  if (checked.findings.length > 0) {
    const n = checked.findings.length;
    io.stdout(`${n} warning${n === 1 ? '' : 's'} (studio check ${pageIds.join(' ')} lists them)\n`);
  }

  const built = buildBundle({
    model: checked.model,
    fonts,
    feature,
    studioVersion: STUDIO_VERSION,
    head: input.head,
    dirty: input.dirty,
    measures: (archetypes) => shellMeasures(checked.model, archetypes),
  });
  if (!built.bundle) {
    return refuseFindings(io, 'the bundle cannot be built; nothing was exported', built.findings);
  }
  const bundle: BundleFiles = built.bundle;

  // The references (HOF §6): drawn, checked at their size, and photographed, before anything is written.
  let drawn: Awaited<ReturnType<Critic['renderReferences']>>;
  try {
    drawn = await (io.critic ?? realCritic).renderReferences({
      model: checked.model,
      files,
      // the files the bundle keeps: the references draw with the fonts the bundle ships
      fonts: Object.fromEntries(
        Object.entries(fonts).filter(([path]) => `tokens/fonts/${path}` in bundle.binary),
      ),
      plan: referencePlan(checked.model, feature),
      withLayout: stageAtLeast(checked.model.studio?.stage ?? 'pages', 'layout'),
    });
  } catch (error) {
    if (error instanceof realCritic.BrowserUnavailable) return refuse(io, error.message);
    throw error;
  }
  if (hasErrors(drawn.findings)) {
    return refuseFindings(
      io,
      `the references of ${feature} do not check; nothing was exported`,
      drawn.findings,
    );
  }
  if (drawn.findings.length > 0) {
    const n = drawn.findings.length;
    io.stdout(`${n} reference warning${n === 1 ? '' : 's'}\n`);
  }
  for (const reference of drawn.references) {
    bundle.text[`reference/${reference.name}.html`] = reference.html;
    bundle.binary[`reference/${reference.name}.png`] = reference.png.toString('base64');
  }
  const paths = new Set(bundlePaths(bundle));
  checkDestinationContent(dest, feature, paths);

  // Writing: the lock, the interrupted run's leftovers, the bundle, the `.gitignore` line.
  // The gate awaited a browser: the destination is resolved and checked again before and after the lock.
  const recheck = () => {
    if (resolveDestination(dest) !== dest)
      throw new ExportRefused(`${dest} changed while it was checked`);
    checkDestination(dest, join(root, 'design'));
  };
  recheck();
  mkdirSync(dirname(dest), { recursive: true });
  recheck();
  const release = acquireLock(`${dest}.lock`);
  try {
    recheck();
    restoreInterrupted(dest, feature);
    checkDestinationContent(dest, feature, paths);
    publishBundle(dest, feature, bundle, io.exportHooks);
    removeLeftovers(dest, feature);
    if (input.commit === undefined) ignoreExports(root);
  } finally {
    release();
  }
  io.stdout(`exported ${feature} to ${dest} (${paths.size} files)\n`);
  return EXIT.ok;
}
