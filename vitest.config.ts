import { configDefaults, defineConfig } from 'vitest/config';

const canvasBrowser = 'packages/cli/src/canvas.browser.test.ts';

export default defineConfig({
  test: {
    maxWorkers: 2,
    // The browser tests start Chromium: 60 s each.
    testTimeout: 60_000,
    // The demo model's stylesheets are read as text by the model checks, not processed.
    css: { include: [/packages\/core\/(fixtures|seed)\/.*\.css/] },
    projects: [
      {
        extends: true,
        test: {
          name: 'studio',
          include: [
            'packages/*/src/**/*.test.{ts,tsx}',
            'apps/*/src/**/*.test.{ts,tsx}',
            'evals/herdr-nav/*.test.mjs',
          ],
          exclude: [...configDefaults.exclude, canvasBrowser],
        },
      },
      {
        extends: true,
        test: {
          name: 'canvas-browser',
          include: [canvasBrowser],
          // Run the canvas suite after the other files have released their Chromium instances.
          sequence: { groupOrder: 1 },
        },
      },
    ],
  },
});
