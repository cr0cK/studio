import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.test.{ts,tsx}', 'apps/*/src/**/*.test.{ts,tsx}'],
    maxWorkers: 2,
    // The browser tests start Chromium: 60 s each.
    testTimeout: 60_000,
    // The demo model's stylesheets are read as text by the model checks, not processed.
    css: { include: [/packages\/core\/(fixtures|seed)\/.*\.css/] },
  },
});
