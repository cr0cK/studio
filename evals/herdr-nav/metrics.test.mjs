import { createRequire } from 'node:module';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { measureDocument } from './metrics.mjs';

const require = createRequire(new URL('../../packages/critic/package.json', import.meta.url));
const { chromium } = require('playwright');

let browser;
let page;
beforeAll(async () => {
  browser = await chromium.launch();
  page = await browser.newPage();
});
afterAll(async () => {
  await browser?.close();
});

test.each([
  { margin: '0 auto', resolved: '43px', spacing: [] },
  { margin: '0 13px', resolved: '13px', spacing: [[13, 2]] },
  { margin: '0 43px 0 auto', resolved: '43px', spacing: [[43, 1]] },
])('measures spacing with margin: $margin', async ({ margin, resolved, spacing }) => {
  await page.setContent(`<!doctype html>
    <style>
      body { margin: 0 }
      .phone { width: 186px }
      .item { width: 100px; margin: ${margin} }
    </style>
    <main class="phone"><div class="item">Item</div></main>`);

  const resolvedSides = await page.locator('.item').evaluate((el) => {
    const style = getComputedStyle(el);
    return [style.marginLeft, style.marginRight];
  });
  expect(resolvedSides).toEqual([resolved, resolved]);
  expect((await page.evaluate(measureDocument)).spacing).toEqual(spacing);
});
