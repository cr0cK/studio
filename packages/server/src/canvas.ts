import { join } from 'node:path';
import {
  FILES,
  type Finding,
  impactOfFiles,
  layoutPage,
  loadModel,
  type Model,
  own,
  STANDARD_VIEWPORTS,
  STRESS_SETS,
  stageAtLeast,
} from '@studio/core';
import { criticHeight, KitWorker, RenderError, type RenderJob } from '@studio/critic';
import { describeThrown, entityPage, kitSheetPage, sizeClassOf } from '@studio/renderer-web';
import { readArtifact } from './checkpoints.js';
import { readDesignFiles, readFonts } from './design-files.js';
import type { Findings } from './findings.js';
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
type Drawing = { status: number; html: string };
const renderFailure = (file: string, message: string): Finding => ({
  check: 'render',
  severity: 'error',
  file,
  message,
});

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

function diagnosticJob(model: Model, query: URLSearchParams): RenderJob | Drawing {
  const invalid = { status: 400, html: 'Invalid diagnostic drawing parameters' };
  const allowed = ['page', 'state', 'width', 'viewport', 'theme', 'fixture'];
  for (const [key, value] of query) {
    if (value === '' || value.length > 1024 || /[\p{Cc}\ufffd]/u.test(value)) return invalid;
    if (key !== 'node' && (!allowed.includes(key) || query.getAll(key).length !== 1))
      return invalid;
  }
  const page = query.get('page');
  const state = query.get('state');
  const theme = query.get('theme') ?? 'light';
  const fixture = query.get('fixture');
  const nodes = query.getAll('node');
  if (
    !page ||
    !(page === '@layout' || /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(page)) ||
    !state ||
    !/^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*$/.test(state) ||
    (theme !== 'light' && theme !== 'dark') ||
    (fixture !== null && !STRESS_SETS.some((name) => name === fixture)) ||
    nodes.length > 128
  )
    return invalid;

  const widthText = query.get('width');
  const id = query.get('viewport') ?? widthText ?? '1280';
  const numeric = /^[1-9][0-9]{0,4}$/.test(id) ? Number(id) : undefined;
  const named = numeric === undefined ? viewportOf(model, id) : undefined;
  const viewport =
    numeric !== undefined && numeric <= 16384
      ? { id, width: numeric, height: criticHeight(numeric) }
      : named;
  if (!viewport || (widthText !== null && widthText !== String(viewport.width))) return invalid;
  const entry =
    page === '@layout' && model.layout
      ? layoutPage(model)
      : model.pages.find(({ id }) => id === page);
  const index = entry?.page.states.findIndex(({ id }) => id === state) ?? -1;
  if (index < 0) return { status: 404, html: 'Diagnostic page or state not found' };
  return {
    pageId: page,
    stateIndex: index,
    viewport,
    theme,
    ...(fixture && { fixture }),
    ...(nodes.length && { outlineNodes: nodes }),
    withLayout: page === '@layout' || stageAtLeast(model.studio?.stage ?? 'ia', 'layout'),
    hrefs: {},
  };
}

export class Canvas {
  private good: GoodDesign | undefined;
  private version = 0;
  private errors: DesignEvent['errors'] = [];
  private watcher: ReturnType<typeof watchDesign> | undefined;
  private readonly visible = new Map<string, URL>();
  private warmed = new Map<string, Promise<Drawing>>();
  private generation = 0;
  private closed = false;

  constructor(
    private readonly root: string,
    private readonly publish: (event: DesignEvent) => void,
    designWritten?: () => void,
    private readonly findings?: Findings,
  ) {
    // Watch before reading so that a save made while the initial files are read is observed.
    try {
      this.watcher = watchDesign(
        join(root, 'design'),
        (change) => {
          this.redraw(change);
          designWritten?.();
        },
        (error) => {
          this.unreadable('watch', error);
          this.findings?.redrawn(this.generation);
        },
        undefined,
        () => {
          this.generation = this.findings?.changed() ?? 0;
        },
      );
    } catch (error) {
      this.unreadable('watch', error);
    }
    this.redraw('all');
  }

  private notify(items: DesignEvent['items'], errors: DesignEvent['errors']): void {
    this.errors = errors;
    const event = { version: ++this.version, items, errors };
    this.publish(event);
  }

  private unreadable(key: string, error: unknown): void {
    const file = (error as NodeJS.ErrnoException | undefined)?.path ?? 'design/';
    this.findings?.render(key, [renderFailure(file, describeThrown(error))]);
  }

  private redraw(change: DesignChange): void {
    const generation = this.generation;
    const drawings = this.refresh(change);
    if (!this.findings) return;
    void Promise.allSettled(drawings).then(() => {
      if (!this.closed) this.findings?.redrawn(generation);
    });
  }

  private refresh(change: DesignChange): Promise<unknown>[] {
    this.warmed = new Map();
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
        this.findings?.render('read', []);
        this.notify([], errors);
        return [];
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
      this.good = { model, fonts, worker };
      this.findings?.render('read', []);
      const reload =
        !restart && touched.length > 0
          ? worker.reload(files).catch((error: unknown) => {
              if (this.good?.model === model) this.unreadable('reload', error);
            })
          : Promise.resolve();
      const refreshes: Promise<unknown>[] = [reload];
      if (this.findings) {
        for (const [key, url] of this.visible) {
          const item = url.pathname.slice('/draw/'.length).replace('/', ':');
          if (items !== 'all' && !items.includes(decodeURIComponent(item))) continue;
          const drawing = this.drawLive(url);
          this.warmed.set(key, drawing);
          refreshes.push(drawing);
        }
      }
      this.findings?.render('reload', []);
      if (items === 'all' || items.length > 0 || this.errors.length > 0) this.notify(items, []);
      return refreshes;
    } catch (error) {
      this.unreadable('read', error);
      return [];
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

  async draw(url: URL): Promise<Drawing> {
    if (url.pathname === '/draw/diagnostic') {
      const design = this.good;
      if (!design) return { status: 409, html: 'design/ has errors' };
      const job = diagnosticJob(design.model, url.searchParams);
      if ('status' in job) return job;
      try {
        const { html } = await this.render(job, design);
        return { status: 200, html };
      } catch (error) {
        return { status: 500, html: describeThrown(error) };
      }
    }

    const key = drawingKey(url);
    const warmed = this.warmed.get(key);
    this.warmed.delete(key);
    const result = await (warmed ?? this.drawLive(url));
    if (this.findings && !this.closed && (result.status === 200 || result.status === 500)) {
      for (const [previous, old] of this.visible) {
        if (
          old.pathname !== url.pathname ||
          old.searchParams.get('theme') !== url.searchParams.get('theme')
        ) {
          this.visible.delete(previous);
          this.findings.render(previous, []);
        }
      }
      this.visible.set(key, url);
      if (this.visible.size > 3) {
        const oldest = this.visible.keys().next().value;
        if (oldest !== undefined) {
          this.visible.delete(oldest);
          this.findings.render(oldest, []);
        }
      }
    }
    return result;
  }

  direction(number: number): Drawing {
    if (!Number.isSafeInteger(number) || number < 1)
      return { status: 400, html: 'Invalid direction' };
    const state = this.good?.model.pages.find(({ page }) => page.sample)?.page.states[0]?.id;
    if (state) {
      try {
        const file = `design/.render/direction-${number}/${state}.light.1280.html`;
        return { status: 200, html: readArtifact(this.root, file).toString('utf8') };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
          return { status: 404, html: 'Cannot read the direction drawing' };
      }
    }
    return { status: 404, html: 'Direction sample drawing not found' };
  }

  private async drawLive(url: URL): Promise<Drawing> {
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
          const message = describeThrown(error);
          if (latest?.model === design.model) {
            const job = pageJob(design.model, url.pathname);
            const page = design.model.pages.find(({ id }) => id === job?.pageId);
            const component = job?.pageId.startsWith('@kit:') ? job.pageId.slice(5) : undefined;
            const file = component
              ? `design/kit/web/${component}.tsx`
              : (page?.file ?? (job?.pageId === '@layout' ? FILES.layout : 'design/'));
            this.findings?.render(drawingKey(url), [
              {
                ...renderFailure(file, message),
                ...(component && { component }),
                ...(page && { page: page.id }),
              },
            ]);
          }
          return { status: 500, html: message };
        }
        design = latest;
      }
    }
  }

  private async drawFrom(url: URL, { model, fonts, worker }: GoodDesign) {
    const job = pageJob(model, url.pathname);
    if (!job) {
      if (this.good?.model === model) this.findings?.render(drawingKey(url), []);
      return { status: 404, html: 'Nothing to draw at this address' };
    }
    const viewport = viewportOf(model, url.searchParams.get('viewport') ?? '1280');
    const theme = url.searchParams.get('theme') ?? 'light';
    if (!viewport || (theme !== 'light' && theme !== 'dark')) {
      return { status: 400, html: 'Unknown viewport or theme' };
    }
    const { html, failures } = await this.render(
      {
        ...job,
        viewport,
        theme,
        frame: sizeClassOf(viewport.width) === 'compact',
        hrefs: Object.fromEntries(
          [...model.states.keys()].map((id) => [id, `/draw/state/${encodeURIComponent(id)}`]),
        ),
      },
      { model, fonts, worker },
    );
    if (this.good?.model === model) {
      const page = model.pages.find(({ id }) => id === job.pageId);
      const state = page?.page.states[job.stateIndex];
      this.findings?.render(
        drawingKey(url),
        failures.map(({ component, message }) => ({
          ...renderFailure(
            component ? `design/kit/web/${component}.tsx` : (page?.file ?? 'design/'),
            message,
          ),
          ...(component && { component }),
          ...(page &&
            state && {
              page: page.id,
              state: state.id,
              width: viewport.width,
              viewport: viewport.id,
              theme,
            }),
        })),
      );
    }
    return { status: 200, html };
  }

  private render(job: RenderJob, { fonts, worker }: GoodDesign) {
    return worker.render({
      ...job,
      fontUrls: Object.fromEntries(
        Object.keys(fonts).map((name) => [name, `${fontPath}?path=${encodeURIComponent(name)}`]),
      ),
    });
  }

  close(): void {
    this.closed = true;
    this.watcher?.close();
    this.good?.worker.close();
    this.visible.clear();
    this.warmed.clear();
  }
}

function drawingKey(url: URL): string {
  return `${url.pathname}?viewport=${url.searchParams.get('viewport') ?? '1280'}&theme=${url.searchParams.get('theme') ?? 'light'}`;
}
