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

Work is specified and delivered with [sdp](docs/specs/README.md). Agents: read [AGENTS.md](AGENTS.md).
