import { type ExecFileSyncOptions, execFileSync } from 'node:child_process';
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IGNORED_DIRS, isScanned } from '@studio/core';
import { isDesignTextFile } from '@studio/server';

function isRealDirectory(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isWorkTreeFile(path: string): boolean {
  try {
    const stat = lstatSync(path);
    return stat.isFile() || stat.isSymbolicLink();
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw error;
  }
}

/** The top of the git work tree holding `dir`, or undefined outside one. */
export function workTreeTop(dir: string): string | undefined {
  try {
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).replace(/\n$/, ''); // git ends the path with one newline; the path itself may end in a space
    return top === '' ? undefined : top;
  } catch {
    return undefined;
  }
}

/**
 * The directory holding `design/`: the given one or its nearest parent in the same git work tree,
 * never one of an enclosing repository.
 */
export function findDesignRoot(cwd: string): string | undefined {
  let dir = resolve(cwd);
  const top = workTreeTop(dir);
  for (;;) {
    // `lstat`: a link named design is never followed, so a write never leaves the project.
    if (isRealDirectory(join(dir, 'design'))) return dir;
    if (top !== undefined && realpathSync(dir) === realpathSync(top)) return undefined;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

export function inGitRepository(dir: string): boolean {
  try {
    const out = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    // Inside `.git` the command succeeds and prints `false`.
    return out.trim() === 'true';
  } catch {
    return false;
  }
}

/**
 * Writes a file by renaming a temporary file over it: a symbolic link at the target is replaced,
 * never followed, so the file it points to stays untouched. An explicit mode overrides the
 * destination's mode before the new file is put in place.
 */
export function writeFileReplacing(
  path: string,
  content: string | Uint8Array,
  mode?: number,
): void {
  writeFilesReplacing([[path, content, mode]]);
}

/**
 * Writes several files like `writeFileReplacing`, all staged before the first is put in place: a
 * name that cannot be staged fails the whole write before any file is replaced. If publishing fails,
 * restore the entries already replaced. An optional parent check guards writes and cleanup.
 */
export function writeFilesReplacing(
  files: [path: string, content: string | Uint8Array, mode?: number | undefined][],
  checkParent?: () => void,
): void {
  const staged: { temp: string; path: string; backup?: string }[] = [];
  const errors: unknown[] = [];
  let published = 0;
  try {
    for (const [path, content, mode] of files) {
      staged.push({ temp: stageFile(path, content, mode, checkParent), path });
    }
    // The last target needs no backup: after its rename there is nothing left to publish.
    for (const entry of staged.slice(0, -1)) {
      checkParent?.();
      const stat = lstatSync(entry.path, { throwIfNoEntry: false });
      if (!stat) continue;
      const backup = `${entry.temp}.previous`;
      const link = stat.isSymbolicLink() ? readlinkSync(entry.path) : undefined;
      checkParent?.();
      if (link === undefined) backUpFile(entry.path, backup, checkParent);
      else symlinkSync(link, backup);
      entry.backup = backup;
    }
    for (const { temp, path } of staged) {
      checkParent?.();
      renameSync(temp, path);
      published++;
    }
  } catch (error) {
    errors.push(error);
    for (const entry of staged.slice(0, published).reverse()) {
      const { path, backup } = entry;
      // If the restore fails, leave the backup available for recovery.
      delete entry.backup;
      try {
        checkParent?.();
        if (backup === undefined) rmSync(path, { force: true });
        else renameSync(backup, path);
      } catch (cause) {
        const from = backup === undefined ? '' : ` from ${backup}`;
        errors.push(new Error(`could not restore ${path}${from}: ${String(cause)}`, { cause }));
      }
    }
  }

  for (const [index, { temp, backup }] of staged.entries()) {
    for (const leftover of [index < published ? undefined : temp, backup]) {
      if (leftover === undefined || !canCleanUp(checkParent)) continue;
      try {
        rmSync(leftover, { force: true });
      } catch (error) {
        errors.push(error);
      }
    }
  }
  if (errors.length > 1) throw new AggregateError(errors, errors.map(String).join('\n'));
  if (errors.length === 1) throw errors[0];
}

function canCleanUp(checkParent: (() => void) | undefined): boolean {
  try {
    checkParent?.();
    return true;
  } catch {
    // The path can no longer be trusted for cleanup either.
    return false;
  }
}

function backUpFile(path: string, backup: string, checkParent: (() => void) | undefined): void {
  try {
    linkSync(path, backup);
    return;
  } catch (error) {
    // Some filesystems or permissions allow replacement but rule out hard links.
    const { code } = error as NodeJS.ErrnoException;
    if (!['EACCES', 'EMLINK', 'ENOTSUP', 'EPERM', 'EXDEV'].includes(code ?? '')) throw error;
  }
  checkParent?.();
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let content: Buffer;
  let mode: number;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error(`${path} is not a regular file`);
    content = readFileSync(fd);
    mode = stat.mode & 0o7777;
  } finally {
    closeSync(fd);
  }
  stageFile(path, content, mode, checkParent, backup);
}

/** Writes the content to a new temporary file next to `path`, and returns its name. */
function stageFile(
  path: string,
  content: string | Uint8Array,
  mode?: number,
  checkParent?: () => void,
  temp = `${path}.${process.pid}.tmp`,
): string {
  if (mode === undefined) {
    try {
      const stat = lstatSync(path);
      // Only a regular file lends its mode; a link gets the default.
      if (stat.isFile()) mode = stat.mode & 0o777;
    } catch {
      // a new file keeps the default mode
    }
  }
  // `wx` throws before creating anything when the name is taken, so a colliding file is never removed.
  checkParent?.();
  const fd = openSync(temp, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, content);
      fchmodSync(fd, mode ?? 0o666 & ~process.umask());
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (canCleanUp(checkParent)) rmSync(temp, { force: true });
    throw error;
  }
  return temp;
}

function requireWriteDirectory(path: string, name: string): void {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) throw new Error(`${name} is a symbolic link`);
  if (!stat.isDirectory()) throw new Error(`${name} is not a directory`);
}

function makeWriteDirectory(path: string): void {
  try {
    mkdirSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  requireWriteDirectory(path, path);
}

const SFNT_SIGNATURES = ['\0\x01\0\0', 'true', 'OTTO', 'ttcf'];
const FONT_SIGNATURES: ReadonlyMap<string, string[]> = new Map([
  ['.ttf', SFNT_SIGNATURES],
  ['.otf', SFNT_SIGNATURES],
  ['.woff', ['wOFF']],
  ['.woff2', ['wOF2']],
]);

function readFontAsset(path: string): Buffer {
  const name = basename(path);
  const ext = extname(name).toLowerCase();
  const signatures = FONT_SIGNATURES.get(ext);
  // HOF §2 collects LICENSE and OFL files next to the fonts.
  const license = /^(?:LICENSE|OFL)/.test(name) && ['', '.txt', '.md'].includes(ext);
  if (!signatures && !license)
    throw new Error(`unsupported font extension or license name: ${name}`);

  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`${name} is not a regular file`);
    if (signatures) {
      const signature = Buffer.alloc(4);
      if (
        readSync(fd, signature, 0, signature.length, 0) !== signature.length ||
        !signatures.includes(signature.toString('latin1'))
      ) {
        throw new Error(`${name} has an invalid font signature`);
      }
    }
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Installs a brief asset under design/fonts without accepting a destination path. */
export function installFontAsset(design: string, source: string, direction?: string): string {
  if (direction !== undefined && !/^[1-9][0-9]*$/.test(direction)) {
    throw new Error('--direction must be a positive integer without leading zeros');
  }
  const fonts = join(design, 'fonts');
  const parent = direction === undefined ? fonts : join(fonts, `direction-${direction}`);
  const target = safeEntryPath(parent, basename(source));
  const content = readFontAsset(source);
  const checkDesign = () => requireWriteDirectory(design, 'design');
  const checkFonts = () => {
    checkDesign();
    requireWriteDirectory(fonts, 'design/fonts');
  };
  // As with extraction, recheck ancestry before mutations made through Node's path APIs.
  const checkParent = () => {
    checkFonts();
    if (parent !== fonts) requireWriteDirectory(parent, parent);
  };
  checkDesign();
  makeWriteDirectory(fonts);
  if (parent !== fonts) {
    checkFonts();
    makeWriteDirectory(parent);
  }
  checkParent();
  const stat = lstatSync(target, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) throw new Error(`${target} is a symbolic link`);
  if (stat && !stat.isFile()) throw new Error(`${target} is not a regular file`);
  writeFilesReplacing([[target, content]], checkParent);
  return `design/${relative(design, target).split(sep).join('/')}`;
}

function releaseExtractionLock(lock: string, fd: number, checkParent: () => void): void {
  try {
    checkParent();
    const held = fstatSync(fd);
    const entry = lstatSync(lock, { throwIfNoEntry: false });
    if (entry?.dev === held.dev && entry.ino === held.ino) rmSync(lock, { force: true });
  } finally {
    closeSync(fd);
  }
}

/** Publishes both extraction reports under one writer lock (FND §5 and §6). */
export function writeExtractionFiles(
  design: string,
  reports: { inventoryJson: string; debtMarkdown: string },
): void {
  const dir = join(design, 'extract');
  const lock = join(dir, '.lock');
  // Node's path operations here cannot be anchored to a directory descriptor. Recheck both
  // directories before each mutation as a best-effort guard against a concurrent replacement.
  const checkDesign = () => requireWriteDirectory(design, 'design');
  const checkParent = () => {
    checkDesign();
    requireWriteDirectory(dir, 'design/extract');
  };
  checkDesign();
  try {
    mkdirSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  checkParent();
  let fd: number;
  try {
    fd = openSync(lock, 'wx', 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    throw new Error(
      `another extraction is in progress or left a lock at ${lock}. Remove it and retry only after confirming that no extraction is running`,
    );
  }
  let releaseError: Error | undefined;
  try {
    writeFileSync(fd, `${process.pid}\n`);
    const writes: [string, string][] = [
      [join(dir, 'inventory.json'), reports.inventoryJson],
      [join(dir, 'debt.md'), reports.debtMarkdown],
    ];
    for (const [path] of writes) {
      const name = `design/extract/${basename(path)}`;
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat?.isSymbolicLink()) throw new Error(`${name} is a symbolic link`);
      if (stat && !stat.isFile()) throw new Error(`${name} exists and is not a file`);
    }
    writeFilesReplacing(writes, checkParent);
  } finally {
    try {
      releaseExtractionLock(lock, fd, checkParent);
    } catch (error) {
      releaseError = new Error(
        `reports were written, but releasing ${lock} failed: ${(error as Error).message}`,
        { cause: error },
      );
    }
  }
  // A report write failure takes precedence over any failure to release the lock.
  if (releaseError) throw releaseError;
}

/** The seed catalog: `packages/core/seed/`, next to `src/` and `dist/` of this package. */
const SEED_DIR = fileURLToPath(new URL('../../core/seed', import.meta.url));

/** The seed catalog as a map of paths relative to `design/` to contents. */
export function readSeedFiles(dir: string = SEED_DIR): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        files[relative(dir, full).split(sep).join('/')] = readFileSync(full, 'utf8');
      }
    }
  };
  walk(dir);
  return files;
}

export interface Changes {
  /** Files that exist now and differ from `HEAD` (added, modified, renamed to, untracked). */
  present: string[];
  /** Files `HEAD` has and the work tree no longer does (deleted, renamed from). */
  removed: string[];
}

const git = (
  cwd: string,
  args: string[],
  options?: Pick<ExecFileSyncOptions, 'env' | 'maxBuffer'>,
): string =>
  execFileSync('git', args, {
    ...options,
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });

/** The main checkout of the work tree holding `dir`, or undefined outside a work tree. */
export function mainCheckoutRoot(dir: string): string | undefined {
  try {
    const output = git(dir, [
      'rev-parse',
      '--is-inside-work-tree',
      '--path-format=absolute',
      '--git-common-dir',
    ]);
    const insideWorkTree = 'true\n';
    if (!output.startsWith(insideWorkTree)) return undefined;
    // Keep any whitespace in the path itself.
    const commonDir = output.slice(insideWorkTree.length).replace(/\n$/, '');
    return dirname(commonDir);
  } catch {
    return undefined;
  }
}

/**
 * The files under `design/` whose work-tree content differs from `HEAD`, the untracked ones
 * included; undefined when there is no `HEAD`. The comparison is against the work tree, including
 * changes hidden by index flags. Export also reads ignored inputs, such as a product's fonts.
 */
export function changedFiles(
  root: string,
  head = resolveCommit(root, 'HEAD'),
  { includeIgnored = false } = {},
): Changes | undefined {
  if (head === undefined) return undefined;
  const present = new Set<string>();
  const removed = new Set<string>();
  const diff = git(root, [
    'diff',
    '--name-status',
    '-z',
    '-M',
    '--relative',
    head,
    '--',
    'design',
  ]).split('\0');
  for (let i = 0; i < diff.length; i++) {
    const status = diff[i] as string;
    if (status === '') continue;
    const path = diff[++i] as string;
    if (status.startsWith('R') || status.startsWith('C')) {
      const to = diff[++i] as string;
      present.add(to);
      if (status.startsWith('R')) removed.add(path);
    } else if (status.startsWith('D')) removed.add(path);
    else present.add(path);
  }
  const untracked = git(root, ['ls-files', '-o', '--exclude-standard', '-z', '--', 'design']).split(
    '\0',
  );
  for (const path of untracked) if (path !== '') present.add(path);
  if (includeIgnored) {
    for (const path of ignoredFiles(root)) present.add(path);
  }

  let recheckRemovals = false;
  for (const path of removed) {
    if (!isWorkTreeFile(join(root, path))) continue;
    // Git reports a staged removal and may also list the same path as untracked.
    // Recompare from a commit-based index to see whether this file actually changed.
    removed.delete(path);
    present.delete(path);
    recheckRemovals = true;
  }

  let hiddenRemoved: string[] = [];
  const compare = recheckRemovals ? diffWorkingTree : possiblyHiddenChanges;
  compare(root, head, (path, status) => {
    if (status === 'D') hiddenRemoved.push(path);
    else present.add(path);
  });
  if (
    hiddenRemoved.length > 0 &&
    git(root, [
      'config',
      '--type=bool',
      '--default=false',
      '--get',
      'core.sparseCheckout',
    ]).trim() === 'true'
  ) {
    // The temporary index sees sparse exclusions as deletions. Only count paths in the checkout.
    const prefix = git(root, ['rev-parse', '--show-prefix']).replace(/\n$/, '');
    try {
      const included = execFileSync('git', ['sparse-checkout', 'check-rules', '-z'], {
        cwd: root,
        encoding: 'utf8',
        input: hiddenRemoved.map((path) => `${prefix}${path}\0`).join(''),
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      hiddenRemoved = included
        .split('\0')
        .filter(Boolean)
        .map((path) => path.slice(prefix.length));
    } catch (error) {
      // Older Git has no check-rules subcommand. Keep only the deletions the ordinary diff found.
      if ((error as { status?: number }).status !== 129) throw error;
      hiddenRemoved = [];
    }
  }
  for (const path of hiddenRemoved) removed.add(path);
  // A file deleted and then recreated is present, not removed.
  for (const path of present) removed.delete(path);
  return { present: [...present].sort(), removed: [...removed].sort() };
}

/** The files of `design/` as `HEAD` holds them, in the shape of `readDesignFiles`. */
export function readHeadFiles(root: string): Record<string, string> {
  const prefix = git(root, ['rev-parse', '--show-prefix']).replace(/\n$/, '');
  const names = git(root, ['ls-tree', '-r', '--name-only', '-z', 'HEAD', '--', 'design'])
    .split('\0')
    .filter(Boolean);
  const files: Record<string, string> = {};
  for (const name of names) {
    // `ls-tree` names are relative to `root`, the directory that holds `design/`.
    const path = name;
    if (!path.startsWith('design/')) throw new Error(`unexpected path ${JSON.stringify(name)}`);
    files[path] = isDesignTextFile(path)
      ? git(root, ['show', `HEAD:${prefix}${path}`], { maxBuffer: 1 << 28 })
      : '';
  }
  return files;
}

/** The commit `rev` names, as a full hash, or undefined when it names none. */
export function resolveCommit(root: string, rev: string): string | undefined {
  try {
    const out = execFileSync(
      'git',
      ['rev-parse', '--verify', '-q', '--end-of-options', `${rev}^{commit}`],
      {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    ).trim();
    return out === '' ? undefined : out;
  } catch {
    return undefined;
  }
}

/**
 * The path a tree entry takes under `dest`: refused when a segment is empty, `.`, `..` or `.git`,
 * when it holds a backslash, or when it would land outside `dest`.
 */
export function safeEntryPath(dest: string, path: string): string {
  const bad =
    path.includes('\\') ||
    path.split('/').some((s) => s === '' || s === '.' || s === '..' || s.toLowerCase() === '.git');
  const full = resolve(dest, path);
  if (bad || path.startsWith('/') || !full.startsWith(resolve(dest) + sep)) {
    throw new Error(`the tree holds an unsafe path: ${JSON.stringify(path)}`);
  }
  return full;
}

/** The files of `design/` at a commit, written under `dest` (no git needed to read them after). */
export function extractDesignAt(root: string, commit: string, dest: string): number {
  const entries = execFileSync('git', ['ls-tree', '-r', '-z', commit, '--', 'design'], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 1 << 28,
  })
    .toString('utf8')
    .split('\0')
    .filter(Boolean);
  let count = 0;
  for (const entry of entries) {
    const m = /^(\d+) (\w+) ([0-9a-f]+)\t([\s\S]*)$/.exec(entry);
    // A file only: a link or a submodule of `design/` is not read.
    if (m?.[2] !== 'blob' || m[1] === '120000') continue;
    const name = m[4] as string;
    // `ls-tree` names are relative to `root`, the directory that holds `design/`.
    const path = name;
    if (!path.startsWith('design/')) throw new Error(`unexpected path ${JSON.stringify(name)}`);
    const content = execFileSync('git', ['cat-file', 'blob', m[3] as string], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 1 << 28,
    });
    const full = safeEntryPath(dest, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
    count++;
  }
  return count;
}

/** Tracked differences that ordinary Git status checks can miss. */
export function possiblyHiddenChanges(
  root: string,
  head: string,
  recordStatus?: (path: string, status: string) => void,
): string[] {
  const entries = git(root, ['ls-files', '-v', '-z', '--', 'design'], { maxBuffer: 1 << 28 }).split(
    '\0',
  );
  // S marks skip-worktree, and lowercase tags mark assume-unchanged.
  if (!entries.some((entry) => /^[Sa-z] /.test(entry))) return [];
  // `add --refresh` needs a path that exists in the index built from the commit.
  if (git(root, ['ls-tree', '-z', head, '--', 'design']) === '') return [];

  return diffWorkingTree(root, head, recordStatus);
}

function diffWorkingTree(
  root: string,
  head: string,
  recordStatus?: (path: string, status: string) => void,
): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'studio-export-index-'));
  try {
    // An index built from the commit has no assume-unchanged or skip-worktree bits to hide edits.
    const env = { ...process.env, GIT_INDEX_FILE: join(dir, 'index') };
    // Keep disposable index writes out of the repository and away from its index hooks.
    const gitWithTempIndex = (args: string[]) =>
      git(
        root,
        [
          '-c',
          'core.splitIndex=false',
          '-c',
          'core.sparseCheckout=false',
          '-c',
          `core.hooksPath=${dir}`,
          ...args,
        ],
        { env },
      );
    gitWithTempIndex(['read-tree', '--no-sparse-checkout', head]);
    // Refresh stat data only for design/ in the temporary index, without staging any content.
    gitWithTempIndex(['add', '--refresh', '--', 'design']);
    const diff = gitWithTempIndex([
      'diff-index',
      '--no-ext-diff',
      '--no-renames',
      '--name-status',
      '-z',
      '--relative',
      head,
      '--',
      'design',
    ]).split('\0');
    const paths: string[] = [];
    for (let i = 0; i < diff.length - 1; i += 2) {
      const path = diff[i + 1] as string;
      paths.push(path);
      recordStatus?.(path, diff[i] as string);
    }
    return paths;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Git-ignored inputs under `design/`, outside the export and render outputs. */
function ignoredFiles(root: string): string[] {
  return git(root, [
    'ls-files',
    '-o',
    '-i',
    '--exclude-standard',
    '-z',
    '--',
    'design',
    ':(exclude)design/.export',
    ':(exclude)design/.render',
  ])
    .split('\0')
    .filter(Boolean);
}

export interface Sources {
  /** Source files by display path, `/`-separated. */
  files: Record<string, string>;
  /** Files named or found that could not be read. */
  unread: { file: string; reason: string }[];
}

/** Recognize the format-1 export manifest (HOF §1) without following a symbolic link. */
function isExportBundle(dir: string): boolean {
  const marker = join(dir, 'bundle.json');
  try {
    if (!lstatSync(marker, { throwIfNoEntry: false })?.isFile()) return false;
    const { format, feature, studioVersion, head, dirty } = JSON.parse(
      readFileSync(marker, 'utf8'),
    ) as Record<string, unknown>;
    return (
      format === 1 &&
      typeof feature === 'string' &&
      typeof studioVersion === 'string' &&
      (typeof head === 'string' || head === null) &&
      typeof dirty === 'boolean'
    );
  } catch {
    // An unreadable or malformed manifest is not evidence that these sources are generated.
    return false;
  }
}

/**
 * The Dart and CSS files under the given paths, taken from `cwd` (FND §6.1), by path relative to
 * `base`, the directory holding `design/`, so a location does not depend on where the command runs;
 * a path outside `base` is shown whole. Symbolic links met while walking are not
 * followed, and ignored directories, export bundles and `skipDir` (the design model itself)
 * are not entered. Throws when a path does not exist.
 */
export function readSources(
  inputs: string[],
  cwd: string,
  base: string,
  skipDir?: string,
): Sources {
  const files: Record<string, string> = {};
  const unread: Sources['unread'] = [];
  const ignored = new Set([...IGNORED_DIRS, '.git']);
  const real = (path: string) => {
    try {
      return realpathSync(path);
    } catch {
      return resolve(path);
    }
  };
  const skipped = skipDir === undefined ? undefined : real(skipDir);
  const posix = (path: string) => path.split(sep).join('/');
  const inspectInput = (root: string, parents: string[]) => {
    // Start at the model's parent so links and ignored directories above it are allowed.
    let path = base;
    for (const name of parents) {
      path = join(path, name);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) return 'a symbolic link';
      if (stat.isDirectory() && ignored.has(name)) return 'an ignored directory';
      if (stat.isDirectory() && isExportBundle(path)) return 'a studio export bundle';
    }

    const stat = lstatSync(root);
    if (stat.isSymbolicLink()) return 'a symbolic link';
    if (ignored.has(basename(root))) return 'an ignored directory';
    if (stat.isDirectory() && isExportBundle(root)) return 'a studio export bundle';
    return stat;
  };
  for (const input of inputs) {
    const root = resolve(cwd, input);
    const rel = relative(base, root);
    const inside = rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
    let inspected: ReturnType<typeof inspectInput>;
    try {
      inspected = inspectInput(root, inside ? rel.split(sep).slice(0, -1) : []);
    } catch {
      throw new Error(`no such path: ${input}`);
    }
    // Outside the repository a path is shown whole: two inputs cannot share a name.
    const display = (full: string) => {
      if (!inside) return posix(full);
      const rel = posix(relative(resolve(base), full));
      return rel === '' ? basename(full) : rel;
    };
    // Keep the model's own skip reason even when it is reached through an alias.
    const realRoot = real(root);
    if (
      skipped !== undefined &&
      (realRoot === skipped || realRoot.startsWith(`${skipped}${sep}`))
    ) {
      unread.push({
        file: display(root),
        reason: 'inside design/, which is the model, not a source',
      });
      continue;
    }
    if (typeof inspected === 'string') {
      unread.push({ file: display(root), reason: inspected });
      continue;
    }
    const read = (full: string) => {
      try {
        files[display(full)] = readFileSync(full, 'utf8');
      } catch (error) {
        unread.push({ file: display(full), reason: `cannot read: ${(error as Error).message}` });
      }
    };
    if (inspected.isFile()) {
      if (!isScanned(basename(realRoot), false)) {
        const generated = /\.(g|freezed)\.dart$/.test(realRoot);
        unread.push({
          file: display(root),
          reason: generated ? 'a generated file' : 'not a Dart or CSS file',
        });
      } else read(root);
      continue;
    }
    const walk = (dir: string) => {
      let entries: import('node:fs').Dirent[];
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch (error) {
        unread.push({ file: display(dir), reason: `cannot read: ${(error as Error).message}` });
        return;
      }
      for (const entry of entries.sort((a, b) =>
        a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
      )) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!ignored.has(entry.name) && real(full) !== skipped && !isExportBundle(full))
            walk(full);
        } else if (entry.isFile() && isScanned(entry.name, false)) read(full);
      }
    };
    walk(root);
  }
  return { files, unread };
}
