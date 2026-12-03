import { afterAll, beforeAll, expect, test } from 'vitest';
import { type BrowserSession, openBrowser } from './browser.js';
import { type MeasureArgs, measure, type RawFinding } from './measure.js';
import { isolateTempDir } from './test-temp.js';

let session: BrowserSession;
let cleanTempDir: (() => void) | undefined;
beforeAll(async () => {
  cleanTempDir = isolateTempDir();
  session = await openBrowser();
}, 60_000);
afterAll(async () => {
  try {
    await session?.close();
  } finally {
    cleanTempDir?.();
  }
});

const ARGS: MeasureArgs = {
  spaceValues: [0, 4, 8, 16],
  minTarget: 44,
  truncate: { Ellipsis: true, Plain: false },
  interactive: {},
  sizeClass: 'expanded',
};

/** Measures a snippet of HTML at 400 px wide. */
function run(body: string, args: Partial<MeasureArgs> = {}): Promise<RawFinding[]> {
  return session.withPage(async (page) => {
    await page.setViewportSize({ width: 400, height: 800 });
    await page.setContent(
      `<!doctype html><html lang="en"><head><title>t</title><style>*{box-sizing:border-box;margin:0;padding:0}</style></head><body>${body}</body></html>`,
    );
    return (await page.evaluate(
      `(${measure.toString()})(${JSON.stringify({ ...ARGS, ...args })})`,
    )) as RawFinding[];
  });
}

const ids = (findings: RawFinding[]) => [...new Set(findings.map((f) => f.check))];

test('a clean snippet raises nothing', async () => {
  expect(await run('<h1>Title</h1><p>text</p>')).toEqual([]);
});

test('spacing: off the scale raises, on the scale and auto margins do not', async () => {
  expect(ids(await run('<h1>t</h1><div style="padding:6px">x</div>'))).toEqual([
    'off-scale-spacing',
  ]);
  expect(
    await run('<h1>t</h1><div style="padding:8px;display:flex;gap:16px"><i>a</i><i>b</i></div>'),
  ).toEqual([]);
  // a centered block: its used margin is not on the scale, its computed value is auto
  expect(await run('<h1>t</h1><div style="width:200px;margin:0 auto">x</div>')).toEqual([]);
});

test('alignment: a centered Stack raises nothing, a 2 px offset in a start Stack does', async () => {
  const stack = (align: string) =>
    `<h1>t</h1><div data-studio-type="Stack" data-studio-align="${align}" style="display:flex;flex-direction:column;align-items:${align === 'center' ? 'center' : 'flex-start'}"><div style="width:100px">a</div><div style="width:105px">b</div></div>`;
  expect(await run(stack('center'))).toEqual([]);
  const odd = `<h1>t</h1><div data-studio-type="Stack" data-studio-align="start" style="display:flex;flex-direction:column;align-items:flex-start"><div style="width:100px">a</div><div style="width:100px;position:relative;left:2px">b</div></div>`;
  expect(ids(await run(odd))).toEqual(['alignment']);
});

test('touch target: an input hidden in its label is measured by the label', async () => {
  const hidden = (size: number) =>
    `<h1>t</h1><label style="display:block;width:${size}px;height:${size}px"><input type="checkbox" style="opacity:0;position:absolute"></label>`;
  expect(await run(hidden(48))).toEqual([]);
  expect(ids(await run(hidden(30)))).toEqual(['touch-target']);
  expect(ids(await run('<h1>t</h1><button style="width:30px;height:30px">x</button>'))).toEqual([
    'touch-target',
  ]);
});

test('overflow: a scroll container is never a finding, a wide child of a visible box is', async () => {
  const wide = '<div style="width:900px;height:20px">w</div>';
  expect(await run(`<h1>t</h1><div style="width:200px;overflow:auto">${wide}</div>`)).toEqual([]);
  const found = await run(`<h1>t</h1><div style="width:200px">${wide}</div>`);
  expect(ids(found)).toContain('overflow');
});

test('truncation: allowed with a title, a finding without one or without the contract', async () => {
  const cut = (component: string, title: string) =>
    `<h1>t</h1><div data-studio-component="${component}"><span ${title} style="display:block;width:50px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">a long label that is cut</span></div>`;
  expect(await run(cut('Ellipsis', 'title="a long label that is cut"'))).toEqual([]);
  expect(ids(await run(cut('Ellipsis', '')))).toEqual(['truncation']);
  expect(ids(await run(cut('Plain', 'title="x"')))).toEqual(['truncation']);
  // a title that is not the cut text does not supply it
  expect(ids(await run(cut('Ellipsis', 'title="x"')))).toEqual(['truncation']);
  // text cut vertically by a fixed height is cut too
  expect(
    ids(
      await run(
        '<h1>t</h1><div data-studio-component="Plain" style="height:20px;overflow:hidden;width:60px">a long label that wraps onto many lines</div>',
      ),
    ),
  ).toEqual(['truncation']);
});

test('truncation: a viewport-height component with the studio-screen class still reports clipped text', async () => {
  const found = await run(
    '<h1>t</h1><div class="studio-screen" data-studio-component="Plain" style="height:800px;overflow:hidden"><p style="margin-top:792px">a cut label</p></div>',
  );
  expect(found.filter((f) => f.check === 'truncation')).toMatchObject([
    { severity: 'error', component: 'Plain' },
  ]);
});

test('truncation: a reference screen shorter than the viewport reports vertically clipped text', async () => {
  const found = await run(
    '<h1>t</h1><div class="studio-screen studio-screen--reference" style="height:600px;overflow:hidden"><p style="position:relative;top:592px">a cut label</p></div>',
  );
  expect(ids(found)).toEqual(['truncation']);
});

test.each([
  ['horizontal clipping', 'overflow:hidden;white-space:nowrap'],
  ['ellipsis', 'overflow:hidden;white-space:nowrap;text-overflow:ellipsis'],
  [
    'line clamping',
    'overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:1',
  ],
])('truncation: a reference screen still reports %s', async (_kind, style) => {
  const found = await run(
    `<h1>t</h1><div class="studio-screen studio-screen--reference" style="width:50px;height:800px;${style}">${'long label '.repeat(60)}</div>`,
  );
  expect(ids(found)).toEqual(['truncation']);
});

test('line length: over 75 characters per line is an error, under 45 a warning at expanded', async () => {
  const text = 'word '.repeat(60).trim();
  const long = await run(
    `<h1>t</h1><p data-studio-role="body" style="width:380px;font-size:8px">${text}</p>`,
  );
  expect(long.map((f) => [f.check, f.severity])).toEqual([['line-length', 'error']]);
  const short = await run(
    `<h1>t</h1><p data-studio-role="body" style="width:120px;font-size:16px">${text}</p>`,
  );
  expect(short.map((f) => [f.check, f.severity])).toEqual([['line-length', 'warning']]);
  expect(
    await run(`<h1>t</h1><p data-studio-role="body" style="width:120px">${text}</p>`, {
      sizeClass: 'compact',
    }),
  ).toEqual([]);
});

test('headings: exactly one h1 and no skipped level', async () => {
  expect(ids(await run('<h1>a</h1><h3>b</h3>'))).toEqual(['heading-order']);
  expect(ids(await run('<h1>a</h1><h1>b</h1>'))).toEqual(['heading-order']);
  expect(ids(await run('<h2>a</h2>'))).toEqual(['heading-order']);
  expect(await run('<h1>a</h1><h2>b</h2><h3>c</h3><h2>d</h2>')).toEqual([]);
});

test('a percentage gap is measured as laid out', async () => {
  const flex = (gap: string) =>
    `<h1>t</h1><div style="display:flex;width:350px;gap:${gap}"><span>a</span><span>b</span></div>`;
  // 4% of 350 px is 14 px: off the scale
  expect(ids(await run(flex('4%')))).toContain('off-scale-spacing');
  // 8px is on it; 4.5714% of 350 px is 16 px
  expect(ids(await run(flex('8px')))).not.toContain('off-scale-spacing');
  expect(ids(await run(flex('calc(100% / 21.875)')))).not.toContain('off-scale-spacing');
});

test('a calc() gap with a percentage reads the content box of a padded container', async () => {
  const box = `<h1>t</h1><div style="display:flex;width:216px;padding:8px;gap:calc(4% + 8px)"><span>a</span><span>b</span></div>`;
  // content 200 px: 4% + 8px = 16 px, on the scale (a padding-box read gives 16.64 px)
  expect(ids(await run(box))).not.toContain('off-scale-spacing');
});

test('a percentage gap under a transform is read in layout pixels', async () => {
  const body = `<h1>t</h1><div style="display:flex;width:200px;gap:4%;transform:scaleX(0.5);transform-origin:0 0"><span>a</span><span>b</span></div>`;
  // 4% of 200 px is 8 px, on the scale, scaled or not
  expect(ids(await run(body))).not.toContain('off-scale-spacing');
});

test('a percentage gap under a rotation is read in layout pixels', async () => {
  const body = `<h1>t</h1><div style="display:flex;width:200px;height:100px;gap:4%;transform:rotate(45deg)"><span>a</span><span>b</span></div>`;
  expect(ids(await run(body))).not.toContain('off-scale-spacing');
});
