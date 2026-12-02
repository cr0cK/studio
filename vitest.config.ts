import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.test.{ts,tsx}', 'apps/*/src/**/*.test.{ts,tsx}'],
    maxWorkers: 2,
    // The demo model's stylesheets are read as text by the model checks, not processed.
    css: { include: [/packages\/core\/(fixtures|seed)\/.*\.css/] },
  },
});
