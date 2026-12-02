# @studio/critic

The render worker, Chromium and the render checks (FND §3, §4.2, §4.3).

- `KitWorker`: a Node child process that bundles `design/kit/web/` with esbuild (`react` and `react/jsx-runtime`
  external, resolved to studio's own React) and draws states with `@studio/renderer-web`. A render that takes
  too long ends the worker and fails the state. With `deterministic` (an export, HOF §1) the worker runs with
  `TZ=UTC`, and before it loads the kit `Date` is fixed at 2026-01-01T12:00:00Z, `Intl.DateTimeFormat#format`
  without a date formats that instant, and `Math.random`, `crypto.randomUUID` and `crypto.getRandomValues` draw
  from generators seeded with 1 (`determinism.ts`).
- `openBrowser()`: one headless Chromium, a pool of 4 pages. It is closed by `close()`, on SIGINT and SIGTERM.
- `runRenderChecks(options)`: draws each state at the widths of FND §4.2 and measures it (`measure.ts` runs in
  the page) with axe (`@axe-core/playwright`). Findings that repeat across widths are merged.
- `renderPictures(options)`: the pictures of `studio render`, scale factor 2, the compact class in a device
  frame, and the contact sheet.
- `renderReferences(options)`: the references of a handoff bundle (HOF §6): each state's self-contained
  document (`reference` mode of the renderer: the screen is the viewport, clipped, nothing moves), the render
  checks of FND §4.2 on it at its size and scale factor 1 (geometry on the light ones, axe on the light ones and
  the dark `1280`), and its PNG at scale factor 2, the viewport only. Three phases, one Chromium at a time.

The browser is installed with `pnpm --filter @studio/critic exec playwright install chromium`.
