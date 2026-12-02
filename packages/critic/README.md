# @studio/critic

The render worker, Chromium and the render checks (FND §3, §4.2, §4.3).

- `KitWorker`: a Node child process that bundles `design/kit/web/` with esbuild (`react` and `react/jsx-runtime`
  external, resolved to studio's own React) and draws states with `@studio/renderer-web`. A render that takes
  too long ends the worker and fails the state.
- `openBrowser()`: one headless Chromium, a pool of 4 pages. It is closed by `close()`, on SIGINT and SIGTERM.
- `runRenderChecks(options)`: draws each state at the widths of FND §4.2 and measures it (`measure.ts` runs in
  the page) with axe (`@axe-core/playwright`). Findings that repeat across widths are merged.
- `renderPictures(options)`: the pictures of `studio render`, scale factor 2, the compact class in a device
  frame, and the contact sheet.

The browser is installed with `pnpm --filter @studio/critic exec playwright install chromium`.
