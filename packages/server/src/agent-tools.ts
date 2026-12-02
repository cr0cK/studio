import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { type Finding, findingSchema, loadModel } from '@studio/core';
import { ApiError, fields, integer, oneOf, text } from './arguments.js';
import type { Commands } from './commands.js';
import { readDesignFiles } from './design-files.js';

const pageName = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const stateName = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*$/;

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
  constructor(
    private readonly root: string,
    private readonly commands: Commands,
  ) {}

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
    const design = join(root, 'design');
    if (realpathSync(design) !== design) {
      throw new ApiError('invalid-artifact', 'design must be a directory without symlinks');
    }
    const base = join(design, '.render');
    try {
      mkdirSync(base);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    if (!lstatSync(base).isDirectory() || realpathSync(base) !== base) {
      throw new ApiError('invalid-artifact', 'design/.render must be a directory without symlinks');
    }
    const dir = mkdtempSync(join(base, 'studio-'));
    try {
      const files = strings(await this.commands.json([...args, '--out', dir]));
      return files.map((file) => {
        if (!/^[\w-]+\.(?:light|dark)\.[\w-]+\.(?:html|png)$/.test(file)) {
          throw new ApiError('command', 'studio render returned an invalid file path', 500);
        }
        return relative(root, join(dir, file));
      });
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      throw error;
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
