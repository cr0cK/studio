import { join } from 'node:path';
import {
  FILES,
  impactOfFiles,
  layoutPage,
  loadModel,
  type Model,
  own,
  STANDARD_VIEWPORTS,
  stageAtLeast,
} from '@studio/core';
import { KitWorker, RenderError, type RenderJob } from '@studio/critic';
import { describeThrown, entityPage, kitSheetPage, sizeClassOf } from '@studio/renderer-web';
import { readDesignFiles, readFonts } from './design-files.js';
import { type DesignChange, watchDesign } from './watch.js';

export interface DesignEvent {
  version: number;
  items: string[] | 'all';
  errors: { file: string; message: string }[];
}

interface GoodDesign {
  model: Model;
  fonts: Record<string, string>;
  worker: KitWorker;
}

export const fontPath = '/api/design-font';
const CODE_FILE = /\.(?:tsx?|jsx?|mjs|cjs)$/;
const MAX_DRAW_ATTEMPTS = 5;

function changedKeys(before: Record<string, string> | undefined, after: Record<string, string>) {
  return [...new Set([...Object.keys(before ?? {}), ...Object.keys(after)])].filter(
    (path) => own(before, path) !== own(after, path),
  );
}

function treeOf(model: Model | undefined) {
  const features = new Map<
    string,
    {
      name: string;
      pages: {
        id: string;
        title: string;
        states: { id: string; label: string; viewports: string[] }[];
      }[];
    }
  >();
  for (const { id, feature, page } of model?.pages ?? []) {
    const group = features.get(feature) ?? { name: feature, pages: [] };
    group.pages.push({
      id,
      title: page.title,
      states: page.states.map(({ id, label, viewports }) => ({
        id,
        label,
        viewports: viewports ?? [],
      })),
    });
    features.set(feature, group);
  }
  return {
    features: [...features.values()],
    kit: Object.entries(model?.kit ?? {}).map(([name, { kit }]) => ({
      name,
      hasExamples: kit.examples !== undefined,
    })),
    entities: Object.entries(model?.entities ?? {}).map(([name, entity]) => ({
      name,
      label: entity.label,
    })),
    hasLayout: model?.layout !== undefined,
  };
}

/** Run core's dependency rules on the sheets as well as on real pages. */
function impactedItems(model: Model, files: string[]): string[] {
  files = files.filter((file) => !file.endsWith('.md') || file.startsWith('design/patterns/'));
  if (files.length === 0) return [];
  const pageIds = new Set(impactOfFiles(model, files));
  const keys = model.pages
    .filter((page) => pageIds.has(page.id))
    .flatMap(({ page }) => page.states.map(({ id }) => `state:${id}`));

  if (files.includes(FILES.entities)) {
    keys.push(...Object.keys(model.entities ?? {}).map((name) => `entity:${name}`));
  }

  const sheets = [
    ...Object.keys(model.kit).map((name) => kitSheetPage(model, name)),
    ...Object.keys(model.entities ?? {}).map((name) => entityPage(model, name)),
  ].filter((entry) => entry !== undefined);
  // A change in the layout should not reach the sheets, which are always drawn on their own.
  const { layout, ...withoutLayout } = model;
  const sheetFiles = files.filter((file) => !file.startsWith('design/layout/'));
  keys.push(
    ...impactOfFiles({ ...withoutLayout, pages: sheets }, sheetFiles).map((id) => id.slice(1)),
  );
  if (layout && impactOfFiles({ ...model, pages: [layoutPage(model)] }, files).length > 0) {
    keys.push('layout');
  }
  return keys;
}

function viewportOf(model: Model, id: string): RenderJob['viewport'] | undefined {
  const standard = STANDARD_VIEWPORTS.find((v) => v.id === id);
  const extra = own(model.studio?.viewports, id);
  return standard ?? (extra && { id, ...extra });
}

function pageJob(
  model: Model,
  pathname: string,
): Pick<RenderJob, 'pageId' | 'stateIndex' | 'withLayout'> | undefined {
  if (pathname === '/draw/layout' && model.layout) {
    return { pageId: '@layout', stateIndex: 0, withLayout: true };
  }
  const match = /^\/draw\/(state|kit|entity)\/([^/]+)$/.exec(pathname);
  if (!match?.[2]) return undefined;
  const id = decodeURIComponent(match[2]);
  if (match[1] === 'state') {
    const state = model.states.get(id);
    return (
      state && {
        pageId: state.page,
        stateIndex: state.index,
        withLayout: model.studio !== undefined && stageAtLeast(model.studio.stage, 'layout'),
      }
    );
  }
  if (match[1] === 'kit' ? own(model.kit, id) : own(model.entities, id)) {
    return { pageId: `@${match[1]}:${id}`, stateIndex: 0, withLayout: false };
  }
  return undefined;
}

export class Canvas {
  private good: GoodDesign | undefined;
  private version = 0;
  private errors: DesignEvent['errors'] = [];
  private watcher: ReturnType<typeof watchDesign> | undefined;

  constructor(
    private readonly root: string,
    private readonly publish: (event: DesignEvent) => void,
    designWritten?: () => void,
  ) {
    // Watch before reading so that a save made while the initial files are read is observed.
    try {
      this.watcher = watchDesign(
        join(root, 'design'),
        (change) => {
          this.refresh(change);
          designWritten?.();
        },
        (error) => this.unreadable(error),
      );
    } catch (error) {
      this.unreadable(error);
    }
    if (this.watcher) this.refresh('all');
  }

  private notify(items: DesignEvent['items'], errors: DesignEvent['errors']): void {
    this.errors = errors;
    const event = { version: ++this.version, items, errors };
    this.publish(event);
  }

  private unreadable(error: unknown): void {
    const file = (error as NodeJS.ErrnoException | undefined)?.path ?? 'design/';
    this.notify([], [{ file, message: describeThrown(error) }]);
  }

  private refresh(change: DesignChange): void {
    try {
      const files = readDesignFiles(this.root);
      const { model, findings, fatal } = loadModel(files);
      const errors = findings
        .filter(
          ({ check, file }) =>
            check === 'schema' &&
            !(
              // LIV has an empty IA canvas before there is a layout to draw.
              file === FILES.layout &&
              files[file] === undefined &&
              model.states.size === 0 &&
              model.studio !== undefined &&
              !stageAtLeast(model.studio.stage, 'layout')
            ),
        )
        .map(({ file, message }) => ({ file, message }));
      if (fatal) errors.push({ file: FILES.studio, message: fatal.message });
      if (errors.length > 0) {
        this.notify([], errors);
        return;
      }

      const previous = this.good;
      const fonts = readFonts(this.root);
      const fontFiles = changedKeys(previous?.fonts, fonts).map((path) => `design/fonts/${path}`);
      const changed = [...changedKeys(previous?.model.files, files), ...fontFiles];
      // Diff complete snapshots as well as watching filenames. Linux can report the parent of a
      // renamed directory, and a change made during invalid edits still needs to reach the canvas.
      const touched =
        change === 'all'
          ? changed
          : [
              ...new Set([
                ...changed,
                ...[...change]
                  .map((path) => `design/${path}`)
                  .filter(
                    (path) =>
                      // Equal text is inert, and an editor's transient file is absent from both snapshots.
                      files[path] === '' && previous?.model.files[path] === '',
                  ),
              ]),
            ];
      const restart =
        !previous ||
        fontFiles.length > 0 ||
        touched.some(
          (path) =>
            CODE_FILE.test(path) ||
            (path.startsWith('design/kit/web/') && !/\.(?:css|md)$/.test(path)),
        ) ||
        Object.keys(model.kit).sort().join('\0') !==
          Object.keys(previous.model.kit).sort().join('\0');
      const items =
        !previous || change === 'all'
          ? 'all'
          : [
              ...new Set([
                ...impactedItems(previous.model, touched),
                ...impactedItems(model, touched),
              ]),
            ].sort();
      const worker = restart ? new KitWorker(files, fonts, 10_000) : previous.worker;
      if (restart) previous?.worker.close();
      else if (touched.length > 0) void worker.reload(files).catch(() => undefined);
      this.good = { model, fonts, worker };
      if (items === 'all' || items.length > 0 || this.errors.length > 0) this.notify(items, []);
    } catch (error) {
      this.unreadable(error);
    }
  }

  initialError(): DesignEvent | undefined {
    if (this.errors.length > 0) return { version: this.version, items: [], errors: this.errors };
  }

  snapshot() {
    const model = this.good?.model;
    return {
      version: this.version,
      product: model?.studio?.product ?? null,
      stage: model?.studio?.stage ?? null,
      tree: treeOf(model),
      viewports: model?.studio?.viewports ?? {},
      errors: this.errors,
    };
  }

  font(name: string): string | undefined {
    return own(this.good?.fonts, name);
  }

  async draw(url: URL): Promise<{ status: number; html: string }> {
    let design = this.good;
    if (!design) return { status: 409, html: 'design/ has errors' };
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.drawFrom(url, design);
      } catch (error) {
        if (error instanceof URIError) return { status: 400, html: 'Malformed drawing address' };
        const latest = this.good;
        if (
          attempt === MAX_DRAW_ATTEMPTS ||
          !(error instanceof RenderError) ||
          !latest ||
          latest.worker === design.worker
        ) {
          return { status: 500, html: describeThrown(error) };
        }
        design = latest;
      }
    }
  }

  private async drawFrom(url: URL, { model, fonts, worker }: GoodDesign) {
    const job = pageJob(model, url.pathname);
    if (!job) return { status: 404, html: 'Nothing to draw at this address' };
    const viewport = viewportOf(model, url.searchParams.get('viewport') ?? '1280');
    const theme = url.searchParams.get('theme') ?? 'light';
    if (!viewport || (theme !== 'light' && theme !== 'dark')) {
      return { status: 400, html: 'Unknown viewport or theme' };
    }
    const { html } = await worker.render({
      ...job,
      viewport,
      theme,
      frame: sizeClassOf(viewport.width) === 'compact',
      hrefs: Object.fromEntries(
        [...model.states.keys()].map((id) => [id, `/draw/state/${encodeURIComponent(id)}`]),
      ),
      fontUrls: Object.fromEntries(
        Object.keys(fonts).map((name) => [name, `${fontPath}?path=${encodeURIComponent(name)}`]),
      ),
    });
    return { status: 200, html };
  }

  close(): void {
    this.watcher?.close();
    this.good?.worker.close();
  }
}
