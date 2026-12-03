import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Finding, Model, PageEntry } from '@studio/core';
import { describeThrown, sizeClassOf } from '@studio/renderer-web';
import { type BrowserSession, openBrowser } from './browser.js';
import { criticHeight } from './checks.js';
import { KitWorker } from './worker-client.js';

/** The pictures' viewports (FND §3). */
const STANDARD: Record<string, { width: number; height: number }> = {
  '375': { width: 375, height: 812 },
  '768': { width: 768, height: 1024 },
  '1280': { width: 1280, height: 800 },
};
/** Outside the device frame: its padding (24) and bezel (12), on both sides. */
const FRAME_EXTRA = 72;

export interface Picture {
  page: PageEntry;
  stateIndex: number;
  viewport: string;
  theme: 'light' | 'dark';
  width: number;
  height: number;
  /** `<STATE>.<theme>.<viewport id>`, the files' name without extension. */
  name: string;
}

export interface PictureOptions {
  model: Model;
  files: Record<string, string>;
  fonts?: Record<string, string>;
  /** The states to draw: whole pages, or one of their states. */
  targets: { page: PageEntry; stateIndex?: number | undefined }[];
  viewport?: string | undefined;
  theme?: 'light' | 'dark' | undefined;
  outDir: string;
  withLayout: boolean;
  /** Also write `index.html`, the contact sheet. */
  contactSheet?: boolean;
  renderTimeoutMs?: number;
}

/** The pictures of a set of states: each at its viewports, in both themes (FND §3). */
export function planPictures(options: PictureOptions): Picture[] {
  const { model } = options;
  const out: Picture[] = [];
  for (const { page, stateIndex } of options.targets) {
    page.page.states.forEach((state, index) => {
      if (stateIndex !== undefined && stateIndex !== index) return;
      const standard = ['375', '768', '1280', ...(state.viewports ?? [])];
      const custom =
        options.viewport && /^[1-9][0-9]*$/.test(options.viewport)
          ? Number(options.viewport)
          : undefined;
      const viewports =
        custom && custom <= 16384 && options.viewport ? [options.viewport] : standard;
      for (const viewport of viewports) {
        if (options.viewport !== undefined && options.viewport !== viewport) continue;
        const size =
          STANDARD[viewport] ??
          model.studio?.viewports[viewport] ??
          (custom && custom <= 16384 ? { width: custom, height: criticHeight(custom) } : undefined);
        if (!size) continue;
        for (const theme of ['light', 'dark'] as const) {
          if (options.theme !== undefined && options.theme !== theme) continue;
          out.push({
            page,
            stateIndex: index,
            viewport,
            theme,
            width: size.width,
            height: size.height,
            name: `${state.id}.${theme}.${viewport}`,
          });
        }
      }
    });
  }
  return out;
}

const escapeHtml = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

/** The contact sheet: the pictures grouped by feature and page, each state at its viewports. */
export function contactSheet(model: Model, pictures: Picture[]): string {
  const features = new Map<string, Map<string, Map<number, Picture[]>>>();
  for (const p of pictures) {
    const pages = features.get(p.page.feature) ?? new Map();
    const states = pages.get(p.page.id) ?? new Map<number, Picture[]>();
    states.set(p.stateIndex, [...(states.get(p.stateIndex) ?? []), p]);
    pages.set(p.page.id, states);
    features.set(p.page.feature, pages);
  }
  const body: string[] = [];
  for (const [feature, pages] of [...features].sort((a, b) => a[0].localeCompare(b[0]))) {
    body.push(`<section>\n<h2>${escapeHtml(feature)}</h2>`);
    for (const [pageId, states] of [...pages].sort((a, b) => a[0].localeCompare(b[0]))) {
      body.push(`<section>\n<h3>${escapeHtml(pageId)}</h3>`);
      for (const list of states.values()) {
        const first = list[0] as Picture;
        const state = first.page.page.states[first.stateIndex];
        body.push(
          `<article>\n<h4>${escapeHtml(state?.id ?? '')} <small>${escapeHtml(state?.label ?? '')}</small></h4>\n<div class="row">`,
        );
        for (const p of list) {
          body.push(
            `<figure><a href="${escapeHtml(p.name)}.html"><img src="${escapeHtml(p.name)}.png" alt="${escapeHtml(`${state?.id} ${p.theme} ${p.viewport}`)}" loading="lazy"></a><figcaption>${escapeHtml(`${p.viewport}, ${p.theme}`)}</figcaption></figure>`,
          );
        }
        body.push('</div>\n</article>');
      }
      body.push('</section>');
    }
    body.push('</section>');
  }
  const title = `${model.studio?.product ?? 'studio'} — contact sheet`;
  return `<!doctype html>
<html lang="${escapeHtml(model.studio?.locale ?? 'en')}">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<style>
body { font: 14px/1.4 system-ui, sans-serif; margin: 24px; background: #f4f4f6; color: #16161a; }
h1, h2, h3, h4 { margin: 24px 0 8px; }
small { font-weight: normal; color: #55555f; }
.row { display: flex; gap: 16px; align-items: flex-start; flex-wrap: wrap; }
figure { margin: 0; }
img { display: block; max-width: 320px; max-height: 480px; object-fit: contain; object-position: top left; background: #fff; border: 1px solid #c9c9d1; }
figcaption { color: #55555f; }
</style>
</head>
<body>
<h1>${escapeHtml(title)}</h1>
${body.join('\n')}
</body>
</html>
`;
}

export interface PictureResult {
  written: string[];
  findings: Finding[];
}

async function repairActionLinks(
  session: BrowserSession,
  path: string,
  previous: Record<string, string>,
  hrefs: Record<string, string>,
): Promise<void> {
  const broken = Object.entries(previous).filter(([id, href]) => hrefs[id] !== href);
  if (broken.length === 0) return;

  const html = readFileSync(path, 'utf8');
  if (!broken.some(([, href]) => html.includes(`href="${escapeHtml(href)}"`))) return;

  const repaired = await session.withPage((page) =>
    page.evaluate(
      ({ html, broken, hrefs }) => {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        let changed = false;
        for (const [id, href] of broken) {
          const selector = `a[data-studio-to="${CSS.escape(id)}"][href="${CSS.escape(href)}"]`;
          const fallback = hrefs[id];
          for (const link of doc.querySelectorAll(selector)) {
            if (fallback) link.setAttribute('href', fallback);
            else {
              link.removeAttribute('href');
              link.setAttribute('aria-disabled', 'true');
            }
            changed = true;
          }
        }
        return changed ? `<!doctype html>\n${doc.documentElement.outerHTML}\n` : undefined;
      },
      { html, broken, hrefs },
    ),
  );
  if (repaired !== undefined) writeFileSync(path, repaired);
}

function removePicturePair(outDir: string, name: string): void {
  for (const extension of ['html', 'png']) {
    try {
      rmSync(join(outDir, `${name}.${extension}`), { force: true });
    } catch {
      // The output may be unwritable. Preserve the original render finding.
    }
  }
}

async function drawPictures(
  options: PictureOptions,
): Promise<PictureResult & { failed: Set<string> }> {
  const { model, outDir } = options;
  const pictures = planPictures(options);
  const names = new Set(pictures.map((p) => p.name));
  const stateIds = [...new Set(pictures.map((p) => p.name.split('.')[0] as string))];
  /** The file an action to `stateId` leads to: the same viewport and theme, else the 375 one. */
  const hrefsFor = (picture: Picture, available = names): Record<string, string> =>
    Object.fromEntries(
      stateIds.flatMap((id) => {
        for (const viewport of [picture.viewport, '375']) {
          const name = `${id}.${picture.theme}.${viewport}`;
          if (available.has(name)) return [[id, `${name}.html`]];
        }
        return [];
      }),
    );

  const worker = new KitWorker(
    options.files,
    options.fonts ?? {},
    options.renderTimeoutMs ?? 30_000,
  );
  const session = await openBrowser({ deviceScaleFactor: 2 });
  let done: Picture[] = [];
  const findings = new Map<string, Finding>();
  const failedPictures = new Set<string>();
  const failPicture = (picture: Picture, error: unknown) => {
    removePicturePair(outDir, picture.name);
    failedPictures.add(picture.name);
    findings.set(JSON.stringify([picture.name, 'draw']), {
      check: 'render',
      severity: 'error',
      file: picture.page.file,
      page: picture.page.id,
      state: picture.page.page.states[picture.stateIndex]?.id ?? '',
      message: `the state could not be drawn: ${describeThrown(error)}`,
    });
  };
  try {
    await worker.start();
    let next = 0;
    let stopped = false;
    const lane = async () => {
      for (;;) {
        const picture = pictures[next++];
        if (!picture || stopped) return;
        const state = picture.page.page.states[picture.stateIndex];
        const framed = sizeClassOf(picture.width) === 'compact';
        try {
          const rendered = await worker.render({
            pageId: picture.page.id,
            stateIndex: picture.stateIndex,
            viewport: { id: picture.viewport, width: picture.width, height: picture.height },
            theme: picture.theme,
            withLayout: options.withLayout,
            frame: true,
            hrefs: hrefsFor(picture),
          });
          for (const failure of rendered.failures) {
            const f: Finding = {
              check: 'render',
              severity: 'error',
              file: failure.component
                ? `design/kit/web/${failure.component}.tsx`
                : picture.page.file,
              page: picture.page.id,
              state: state?.id ?? '',
              ...(failure.component ? { component: failure.component } : {}),
              message: failure.message,
            };
            findings.set(JSON.stringify([f.file, f.state, f.message]), f);
          }
          await session.withPage(async (page) => {
            await page.setViewportSize({
              width: picture.width + (framed ? FRAME_EXTRA : 0),
              height: picture.height,
            });
            await page.setContent(rendered.html, { waitUntil: 'load' });
            await page.evaluate(() => document.fonts.ready.then(() => true));
            await page.screenshot({ path: join(outDir, `${picture.name}.png`), fullPage: true });
          });
          // The pair is complete only once the picture exists: the page file goes second.
          writeFileSync(join(outDir, `${picture.name}.html`), rendered.html);
          done.push(picture);
        } catch (error) {
          failPicture(picture, error);
        }
      }
    };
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

    // Correct planned links against completed pairs. A failed rewrite discards its pair,
    // so another pass repairs links to pictures lost during the preceding pass.
    let linked = names;
    for (;;) {
      const completed = new Set(done.map((picture) => picture.name));
      if (completed.size === linked.size) break;
      const survivors: Picture[] = [];
      for (const picture of done) {
        try {
          await repairActionLinks(
            session,
            join(outDir, `${picture.name}.html`),
            hrefsFor(picture, linked),
            hrefsFor(picture, completed),
          );
          survivors.push(picture);
        } catch (error) {
          failPicture(picture, error);
        }
      }
      done = survivors;
      linked = completed;
    }
  } finally {
    worker.close();
    await session.close();
  }
  const written = done.flatMap(({ name }) => [`${name}.png`, `${name}.html`]);
  if (options.contactSheet) {
    writeFileSync(join(outDir, 'index.html'), contactSheet(model, done));
    written.push('index.html');
  }
  return { written, findings: [...findings.values()], failed: failedPictures };
}

function removeStaleStaging(outDir: string): void {
  for (const entry of readdirSync(outDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const pid = Number(/^\.render-staging-([1-9]\d*)$/.exec(entry.name)?.[1]);
    if (!pid || pid > 0x7fff_ffff) continue;
    try {
      process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
        rmSync(join(outDir, entry.name), { recursive: true, force: true });
      }
    }
  }
}

/** Publishes the pictures after all drawing and link repair finish. */
export async function renderPictures(options: PictureOptions): Promise<PictureResult> {
  const { outDir } = options;
  mkdirSync(outDir, { recursive: true });
  removeStaleStaging(outDir);
  const stage = join(outDir, `.render-staging-${process.pid}`);
  mkdirSync(stage);
  try {
    const { written, findings, failed } = await drawPictures({ ...options, outDir: stage });
    for (const name of failed) removePicturePair(outDir, name);
    for (const name of written) renameSync(join(stage, name), join(outDir, name));
    return { written: written.sort(), findings };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
