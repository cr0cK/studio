# studio

A local design tool that sdp calls for its mockup step. It keeps a platform-neutral design model
in the product repo (`design/`), previews it live, and lets builders for each platform read it.

Status: scaffold, no feature yet. See [docs/architecture.md](docs/architecture.md).

```
pnpm install
pnpm dev      # the studio UI, http://localhost:5173
pnpm check    # lint + typecheck + test
pnpm build
```

## Render checks and the browser

`studio render` and the render checks of `studio check` draw the design model in headless Chromium,
driven by [Playwright](https://playwright.dev) (`playwright` and `@axe-core/playwright`, in
`packages/critic`). Install the browser once, and again after a Playwright upgrade:

```
pnpm --filter @studio/critic exec playwright install chromium   # add --with-deps in CI
```

Without Chromium, `studio check` and `studio render` exit 2 and say so. The browser tests (`pnpm
test`) need it, and have a 60 s timeout. At most 4 pages are open at a time, and Chromium is closed
on exit, on error and on SIGINT.

Work is specified and delivered with [sdp](docs/specs/README.md). Agents: read [AGENTS.md](AGENTS.md).
