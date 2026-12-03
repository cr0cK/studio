import {
  type Dirent,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { type Finding, findingSchema, loadModel } from '@studio/core';
import { ApiError, fields, integer, oneOf, text } from './arguments.js';
import type { Commands } from './commands.js';
import { readDesignFiles } from './design-files.js';

const pageName = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const stateName = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*$/;
const renderFile = /^[\w-]+\.(?:light|dark)\.[\w-]+\.(?:html|png)$/;
const renderFolder = /^studio-[a-zA-Z0-9]{6}$/;
const MAX_RENDER_FOLDERS = 20;

function renderBase(root: string, create: boolean): string {
  const design = join(root, 'design');
  if (realpathSync(design) !== design) {
    throw new ApiError('invalid-artifact', 'design must be a directory without symlinks');
  }
  const base = join(design, '.render');
  if (create) {
    try {
      mkdirSync(base);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  if (!lstatSync(base).isDirectory() || realpathSync(base) !== base) {
    throw new ApiError('invalid-artifact', 'design/.render must be a directory without symlinks');
  }
  return base;
}

function isRenderFile(entry: Dirent): boolean {
  return entry.isFile() && renderFile.test(entry.name);
}

function isStaleRender(dir: string): boolean {
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() || realpathSync(dir) !== dir) {
    return false;
  }
  // Legacy renders have no ownership marker. Keep directories with any unexpected contents.
  return readdirSync(dir, { withFileTypes: true }).every((entry) => {
    if (isRenderFile(entry)) return true;
    // An interrupted CLI render can leave unpublished pictures in its staging directory.
    if (!entry.isDirectory() || !/^\.render-staging-[1-9]\d*$/.test(entry.name)) return false;
    const stage = join(dir, entry.name);
    return (
      realpathSync(stage) === stage &&
      readdirSync(stage, { withFileTypes: true }).every(isRenderFile)
    );
  });
}

function name(value: unknown, what: string, pattern: RegExp): string {
  const valid = text(value, what, 256);
  if (!pattern.test(valid)) throw new ApiError('invalid-argument', `invalid ${what}`);
  return valid;
}

function strings(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw new ApiError('command', 'studio returned an invalid list', 500);
  }
  return value;
}

export class AgentTools {
  private readonly renderDirs = new Map<string, 'rendering' | 'finished'>();

  constructor(
    private readonly root: string,
    private readonly commands: Commands,
  ) {}

  /** Called after studio acquires the checkout lock and before it accepts requests. */
  cleanStaleRenders(): void {
    let base: string;
    let entries: Dirent[];
    try {
      base = renderBase(realpathSync(this.root), false);
      entries = readdirSync(base, { withFileTypes: true });
    } catch (error) {
      if (!(error instanceof ApiError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.error('studio: cannot inspect the agent render cache', error);
      }
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !renderFolder.test(entry.name)) continue;
      const dir = join(base, entry.name);
      try {
        if (isStaleRender(dir)) rmSync(dir, { recursive: true, force: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          console.error('studio: cannot clean a stale agent render', error);
        }
      }
    }
  }

  private makeRenderRoom(): void {
    if (this.renderDirs.size < MAX_RENDER_FOLDERS) return;

    // Map iteration preserves creation order when concurrent renders finish out of order.
    const finished: string[] = [];
    for (const [dir, state] of this.renderDirs) {
      if (state === 'rendering') continue;
      if (lstatSync(dir, { throwIfNoEntry: false })) {
        finished.push(dir);
      } else {
        this.renderDirs.delete(dir);
      }
    }
    if (this.renderDirs.size < MAX_RENDER_FOLDERS) return;

    let evictionError: unknown;
    for (const dir of finished) {
      try {
        rmSync(dir, { recursive: true, force: true });
        this.renderDirs.delete(dir);
        return;
      } catch (error) {
        // Keep counting a folder we could not remove and try the next oldest.
        evictionError ??= error;
      }
    }
    if (evictionError) throw evictionError;
    throw new ApiError(
      'render-cache-full',
      'Too many renders in flight. Retry when one finishes.',
      409,
    );
  }

  async render(body: Record<string, unknown>): Promise<string[]> {
    fields(body, ['page', 'state', 'width', 'theme']);
    const page = name(body.page, 'page', pageName);
    const state = body.state === undefined ? undefined : name(body.state, 'state', stateName);
    const args = ['render', state ? `${page}#${state}` : page, '--json'];
    if (body.width !== undefined)
      args.push('--viewport', String(integer(body.width, 'width', 1, 16384)));
    if (body.theme !== undefined)
      args.push('--theme', oneOf(body.theme, 'theme', ['light', 'dark']));

    // Separate invocations cannot overwrite each other's pictures. A failed render publishes no
    // partial output, and a pre-existing link cannot redirect writes outside the product.
    const root = realpathSync(this.root);
    const base = renderBase(root, true);
    this.makeRenderRoom();
    const dir = mkdtempSync(join(base, 'studio-'));
    this.renderDirs.set(dir, 'rendering');
    try {
      const files = strings(await this.commands.json([...args, '--out', dir]));
      return files.map((file) => {
        if (!renderFile.test(file)) {
          throw new ApiError('command', 'studio render returned an invalid file path', 500);
        }
        return relative(root, join(dir, file));
      });
    } catch (error) {
      try {
        rmSync(dir, { recursive: true, force: true });
        this.renderDirs.delete(dir);
      } catch (cleanupError) {
        console.error('studio: cannot clean a failed agent render', cleanupError);
      }
      throw error;
    } finally {
      if (this.renderDirs.has(dir)) this.renderDirs.set(dir, 'finished');
    }
  }

  async check(body: Record<string, unknown>): Promise<Finding[]> {
    fields(body, ['pages', 'changed', 'quick']);
    const { pages, changed, quick } = body;
    const args = ['check', '--json'];
    if (pages !== undefined) {
      if (!Array.isArray(pages) || pages.length > 256) {
        throw new ApiError('invalid-argument', 'pages must be a list of at most 256 page ids');
      }
      args.push(...pages.map((page) => name(page, 'page', pageName)));
    }
    for (const [option, enabled] of [
      ['changed', changed],
      ['quick', quick],
    ] as const) {
      if (enabled !== undefined && typeof enabled !== 'boolean') {
        throw new ApiError('invalid-argument', `${option} must be a boolean`);
      }
      if (enabled) args.push(`--${option}`);
    }
    return this.checkArgs(args);
  }

  async checkChanged(): Promise<Finding[]> {
    return this.checkArgs(['check', '--changed', '--quick', '--json']);
  }

  private async checkArgs(args: string[]): Promise<Finding[]> {
    const value = await this.commands.json(args, [0, 1]);
    const findings = findingSchema.array().safeParse(value);
    if (!findings.success)
      throw new ApiError('command', 'studio check returned invalid findings', 500);
    return findings.data;
  }

  async impact(body: Record<string, unknown>): Promise<string[]> {
    fields(body, ['target']);
    const target = text(body.target, 'target', 4096);
    if (target.startsWith('-') || /\p{Cc}/u.test(target)) {
      throw new ApiError('invalid-argument', 'invalid impact target');
    }
    return strings(await this.commands.json(['impact', target, '--json']));
  }

  entities(body: Record<string, unknown>) {
    fields(body, []);
    return this.model().entities ?? {};
  }

  archetypes(body: Record<string, unknown>) {
    fields(body, []);
    return Object.fromEntries(
      Object.entries(this.model().archetypes).map(([name, { archetype }]) => [name, archetype]),
    );
  }

  private model() {
    const { model, fatal } = loadModel(readDesignFiles(this.root));
    if (fatal) throw new ApiError('model', fatal.message, 409);
    return model;
  }
}
