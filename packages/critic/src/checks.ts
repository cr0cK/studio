import AxeBuilder from '@axe-core/playwright';
import {
  dimensionPx,
  type Finding,
  layoutPage,
  type Model,
  type PageEntry,
  type SizeClass,
  STRESS_SETS,
  usesTypicalSet,
} from '@studio/core';
import { describeThrown, sizeClassOf } from '@studio/renderer-web';
import type { Page } from 'playwright';
import { type BrowserSession, openBrowser } from './browser.js';
import { type MeasureArgs, measure, type RawFinding } from './measure.js';
import { KitWorker, RenderError } from './worker-client.js';

const HEIGHT: Record<SizeClass, number> = { compact: 812, medium: 1024, expanded: 800 };
export const criticHeight = (width: number): number => HEIGHT[sizeClassOf(width)];
/** The widths of FND §4.2: each class's narrowest, and both sides of each boundary. */
const LIGHT_WIDTHS = [360, 599, 600, 839, 840, 1280];
const AXE_WIDTHS = [360, 840, 1280];
const QUICK_WIDTHS = [360, 1280];
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

const GEOMETRY_CHECK_IDS = [
  'off-scale-spacing',
  'kit-margin',
  'alignment',
  'touch-target',
  'overflow',
  'truncation',
  'line-length',
  'heading-order',
] as const;

export const RENDER_CHECK_IDS = [...GEOMETRY_CHECK_IDS, 'axe', 'render'] as const;

export interface Job {
  page: PageEntry;
  stateIndex: number;
  width: number;
  height: number;
  viewport: string;
  theme: 'light' | 'dark';
  fixture?: string | undefined;
  axe: boolean;
  measure: boolean;
}

/** The renders of one state (FND §4.2), or its quick subset (§4.3). */
export function jobsOf(model: Model, page: PageEntry, stateIndex: number, quick: boolean): Job[] {
  const state = page.page.states[stateIndex];
  if (!state) return [];
  const jobs: Job[] = [];
  const at = (
    width: number,
    height: number,
    viewport: string,
    theme: 'light' | 'dark',
    extra: Partial<Job> = {},
  ): Job => ({
    page,
    stateIndex,
    width,
    height,
    viewport,
    theme,
    axe: false,
    measure: theme === 'light',
    ...extra,
  });
  const widths = quick ? QUICK_WIDTHS : LIGHT_WIDTHS;
  for (const width of widths) {
    jobs.push(
      at(width, criticHeight(width), String(width), 'light', {
        axe: AXE_WIDTHS.includes(width),
      }),
    );
  }
  // The dark theme is drawn at 1280, where axe reads it; at 360 no check reads it.
  if (!quick) jobs.push(at(1280, HEIGHT.expanded, '1280', 'dark', { axe: true, measure: false }));
  if (!quick && usesTypicalSet(page.page, stateIndex)) {
    for (const fixture of STRESS_SETS) {
      for (const width of [360, 1280]) {
        jobs.push(at(width, criticHeight(width), String(width), 'light', { fixture }));
      }
    }
  }
  // `--quick` draws the light theme at 360 and 1280 only: no extra viewport.
  for (const name of quick ? [] : (state.viewports ?? [])) {
    const viewport = model.studio?.viewports[name];
    if (viewport) jobs.push(at(viewport.width, viewport.height, name, 'light'));
  }
  return jobs;
}

export interface RenderChecksOptions {
  model: Model;
  /** `design/…` paths to contents, as the model was loaded from. */
  files: Record<string, string>;
  /** The font files as base64, by path under `design/fonts/`. */
  fonts?: Record<string, string>;
  pages: PageEntry[];
  /** Also draw the layout around an empty settings page (stage `layout`). */
  layout: boolean;
  withLayout: boolean;
  quick?: boolean;
  /** One render may take this long; a kit that loops forever fails the state. */
  renderTimeoutMs?: number;
  /** Receives each state when it is done, for progress output. */
  onState?: (page: string, state: string) => void;
}

export interface Context {
  job: Job;
  pageId: string;
  stateId: string;
  file: string;
}

export function toFinding(
  raw: RawFinding,
  ctx: Context,
  origins: Record<string, { file: string; pointer: string }>,
): Finding {
  const first = raw.nodes[0];
  const origin = first ? origins[first] : undefined;
  const component = raw.component;
  return {
    check: raw.check,
    severity: raw.severity,
    file: origin?.file ?? ctx.file,
    ...(origin?.pointer ? { pointer: origin.pointer } : {}),
    page: ctx.pageId,
    state: ctx.stateId,
    width: ctx.job.width,
    viewport: ctx.job.viewport,
    theme: ctx.job.theme,
    ...(ctx.job.fixture ? { fixture: ctx.job.fixture } : {}),
    ...(raw.nodes.length > 0 ? { nodes: raw.nodes } : {}),
    ...(component ? { component } : {}),
    message: raw.message,
  };
}

interface FailedStateRender {
  location: Pick<Finding, 'file' | 'page' | 'state'>;
  missed: { job: Job; cause?: string }[];
}

function failedStateFinding({ location, missed }: FailedStateRender): Finding {
  const jobsByScope = new Map<string, { job: Job; causes: Set<string> }>();
  for (const { job, cause } of missed) {
    const scope = `${job.theme} ${job.viewport}${job.fixture ? ` (${job.fixture})` : ''}`;
    const entry = jobsByScope.get(scope) ?? { job, causes: new Set<string>() };
    if (cause !== undefined) entry.causes.add(cause);
    jobsByScope.set(scope, entry);
  }
  const scopesByChecks = new Map<string, string[]>();
  const scopesByCause = new Map<string, string[]>();
  for (const [scope, { job, causes }] of jobsByScope) {
    if (causes.size === 0) {
      const checks = [...(job.measure ? GEOMETRY_CHECK_IDS : []), ...(job.axe ? ['axe'] : [])].join(
        ', ',
      );
      const scopes = scopesByChecks.get(checks) ?? [];
      scopes.push(scope);
      scopesByChecks.set(checks, scopes);
      continue;
    }
    const description = [...causes].join(', ');
    const scopes = scopesByCause.get(description) ?? [];
    scopes.push(scope);
    scopesByCause.set(description, scopes);
  }
  const causes = Array.from(scopesByCause, ([cause, scopes]) => `${cause} (${scopes.join(', ')})`);
  const skipped = Array.from(
    scopesByChecks,
    ([checks, scopes]) => `${scopes.join(', ')} (${checks})`,
  );
  return {
    check: 'render',
    severity: 'error',
    ...location,
    message: `the state could not be drawn: ${causes.join('. ')}${skipped.length ? `. Not checked: ${skipped.join(', ')}.` : ''}`,
  };
}

export async function runAxe(page: Page): Promise<RawFinding[]> {
  const result = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  const collect = (
    list: typeof result.violations,
    severity: 'error' | 'warning',
  ): { rule: string; help: string; target: string; severity: 'error' | 'warning' }[] =>
    list.flatMap((rule) =>
      rule.nodes.map((n) => ({
        rule: rule.id,
        help: rule.help,
        target: String(n.target.at(-1) ?? ''),
        severity,
      })),
    );
  const found = [...collect(result.violations, 'error'), ...collect(result.incomplete, 'warning')];
  if (found.length === 0) return [];
  // Map each axe target back to the studio node it sits in.
  const names = await page.evaluate(
    (targets) => {
      return targets.map((selector) => {
        try {
          const el = document.querySelector(selector);
          const node = el?.closest('[data-studio-node]');
          const component = el?.closest('[data-studio-component]');
          return {
            node: node?.getAttribute('data-studio-node') ?? null,
            component: component?.getAttribute('data-studio-component') ?? null,
          };
        } catch {
          return { node: null, component: null };
        }
      });
    },
    found.map((f) => f.target),
  );
  return found.map((f, i) => {
    const hit = names[i];
    return {
      check: 'axe',
      severity: f.severity,
      message: `${f.rule}: ${f.help}`,
      nodes: hit?.node ? [hit.node] : [],
      ...(hit?.component ? { component: hit.component } : {}),
    };
  });
}

/** Merges the findings that repeat across widths: one, at its narrowest width, naming the others. */
export function mergeWidths(findings: { finding: Finding; total: number[] }[]): Finding[] {
  const groups = new Map<string, { finding: Finding; widths: Set<number>; total: number[] }>();
  const byWidth = [...findings].sort((a, b) => (a.finding.width ?? 0) - (b.finding.width ?? 0));
  for (const { finding, total } of byWidth) {
    const { width: _w, viewport: _v, ...rest } = finding;
    const key = JSON.stringify(rest);
    const group = groups.get(key);
    if (group) group.widths.add(finding.width as number);
    else groups.set(key, { finding, widths: new Set([finding.width as number]), total });
  }
  return [...groups.values()].map(({ finding, widths, total }) => {
    const sorted = [...widths].sort((a, b) => a - b);
    const everywhere = total.length > 0 && total.every((w) => widths.has(w));
    const out: Finding = { ...finding, width: sorted[0] as number };
    if (!everywhere && sorted.length > 0)
      out.message = `${finding.message} (at ${sorted.join(', ')})`;
    return out;
  });
}

/**
 * Draws every state in Chromium and runs the render checks of FND §4.2. Chromium and the render
 * worker are closed when it returns, or throws.
 */
export async function runRenderChecks(options: RenderChecksOptions): Promise<Finding[]> {
  const { model, quick = false } = options;
  const pages = [...options.pages];
  if (options.layout) pages.push(layoutPage(model));
  const stateIds = model.pages.flatMap((p) => p.page.states.map((s) => s.id));
  const hrefsFor = (viewport: string, theme: string) =>
    Object.fromEntries(stateIds.map((id) => [id, `${id}.${theme}.${viewport}.html`]));
  const measureArgs = (sizeClass: SizeClass) => measureArgsOf(model, sizeClass);

  const worker = new KitWorker(
    options.files,
    options.fonts ?? {},
    options.renderTimeoutMs ?? 30_000,
  );
  let session: BrowserSession | undefined;
  const collected: { finding: Finding; total: number[] }[] = [];
  const failedStates = new Map<string, FailedStateRender>();
  const failures = new Map<string, Finding>();
  try {
    session = await openBrowser();
    await worker.start();
    const queue: Job[] = pages.flatMap((entry) =>
      entry.page.states.flatMap((_, i) => jobsOf(model, entry, i, quick)),
    );
    const totals = new Map<string, number[]>();
    const totalKey = (job: Job, kind: 'measure' | 'axe') =>
      `${job.page.id}/${job.stateIndex}/${job.theme}/${job.fixture ?? ''}/${kind}`;
    for (const job of queue) {
      for (const kind of ['measure', 'axe'] as const) {
        if (job[kind])
          totals.set(totalKey(job, kind), [...(totals.get(totalKey(job, kind)) ?? []), job.width]);
      }
    }
    const activeRenders = new WeakMap<Page, Context>();
    let next = 0;
    let stopped = false;
    const lane = async () => {
      for (;;) {
        const job = queue[next++];
        if (!job || stopped) return;
        const state = job.page.page.states[job.stateIndex];
        if (!state) continue;
        const ctx: Context = { job, pageId: job.page.id, stateId: state.id, file: job.page.file };
        const stateKey = `${job.page.id}/${state.id}`;
        const failed = failedStates.get(stateKey);
        if (failed) {
          failed.missed.push({ job });
          continue;
        }
        let rendered: Awaited<ReturnType<KitWorker['render']>>;
        try {
          rendered = await worker.render({
            pageId: job.page.file === 'design/layout/app.json' ? '@layout' : job.page.id,
            stateIndex: job.stateIndex,
            viewport: { id: job.viewport, width: job.width, height: job.height },
            theme: job.theme,
            fixture: job.fixture,
            withLayout: options.withLayout,
            hrefs: hrefsFor(job.viewport, job.theme),
          });
        } catch (error) {
          // Another lane can report the same state while this request is queued.
          const failure = failedStates.get(stateKey) ?? {
            location: { file: ctx.file, page: ctx.pageId, state: ctx.stateId },
            missed: [],
          };
          failure.missed.push({ job, cause: describeThrown(error) });
          failedStates.set(stateKey, failure);
          continue;
        }
        for (const failure of rendered.failures) {
          const component = failure.component;
          const f: Finding = {
            check: 'render',
            severity: 'error',
            file: component ? `design/kit/web/${component}.tsx` : job.page.file,
            page: ctx.pageId,
            state: ctx.stateId,
            width: job.width,
            viewport: job.viewport,
            theme: job.theme,
            ...(job.fixture ? { fixture: job.fixture } : {}),
            ...(component ? { component } : {}),
            message: failure.message,
          };
          failures.set(JSON.stringify([f.check, f.file, f.page, f.state, f.fixture, f.message]), f);
        }
        if (!job.measure && !job.axe) continue;
        const raws = await (session as BrowserSession).withPage(async (page) => {
          const previous = activeRenders.get(page);
          if (!previous) {
            await page.route(/^https?:/i, (route) => {
              const active = activeRenders.get(page);
              if (active) {
                const raw: RawFinding = {
                  check: 'render',
                  severity: 'error',
                  nodes: [],
                  message: `the state asks the network for ${route.request().url()}`,
                };
                const kind = active.job.measure ? 'measure' : 'axe';
                const total = totals.get(totalKey(active.job, kind)) ?? [];
                collected.push({ finding: toFinding(raw, active, {}), total });
              }
              return route.abort();
            });
          } else if (previous.job.width !== job.width || previous.job.height !== job.height) {
            // Resizing the previous document can load resources it never needed at its own size.
            await page.goto('about:blank');
          }
          await page.setViewportSize({ width: job.width, height: job.height });
          activeRenders.set(page, ctx);
          await page.setContent(rendered.html, { waitUntil: 'load' });
          await page.evaluate(() => document.fonts.ready.then(() => true));
          const found: RawFinding[] = [];
          if (job.measure) {
            const call = `(${measure.toString()})(${JSON.stringify(measureArgs(sizeClassOf(job.width)))})`;
            found.push(...((await page.evaluate(call)) as RawFinding[]));
          }
          if (job.axe) found.push(...(await runAxe(page)));
          return found;
        });
        for (const raw of raws) {
          // axe runs on fewer widths than the geometry checks: its total is its own.
          const total = totals.get(totalKey(job, raw.check === 'axe' ? 'axe' : 'measure')) ?? [];
          collected.push({ finding: toFinding(raw, ctx, rendered.origins), total });
        }
        options.onState?.(ctx.pageId, ctx.stateId);
      }
    };
    // A lane that throws stops the others from taking jobs; the error comes out once all settle.
    const guarded = async () => {
      try {
        await lane();
      } catch (error) {
        stopped = true;
        throw error;
      }
    };
    const settled = await Promise.allSettled(Array.from({ length: 4 }, guarded));
    const failed = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) throw failed.reason;
  } finally {
    worker.close();
    await session?.close();
  }
  return [
    ...mergeWidths(collected),
    ...failures.values(),
    ...Array.from(failedStates.values(), failedStateFinding),
  ];
}

/** What the geometry checks of FND §4.2 read from the model, for one size class. */
export function measureArgsOf(model: Model, sizeClass: SizeClass): MeasureArgs {
  return {
    spaceValues: spaceScale(model),
    minTarget: model.studio?.minTarget ?? 44,
    truncate: Object.fromEntries(Object.entries(model.kit).map(([n, k]) => [n, k.kit.truncate])),
    interactive: Object.fromEntries(
      Object.entries(model.kit).map(([n, k]) => [n, k.kit.interactive]),
    ),
    sizeClass,
  };
}

/** The `space` scale in px. */
export function spaceScale(model: Model): number[] {
  const out = new Set<number>([0]);
  for (const token of model.tokens?.light.values() ?? []) {
    if (token.entry.segments[0] !== 'space') continue;
    const v = dimensionPx(token.value);
    if (v !== undefined) out.add(v);
  }
  return [...out].sort((a, b) => a - b);
}

export { RenderError };
