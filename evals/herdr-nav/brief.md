No owner is present: take the checkpoints yourself, as the skill's unattended run says.

Product: herdr-anywhere, a Flutter client (phone first, landscape and tablet too) to reach SSH hosts
and drive coding agents and shells running in tmux-like panes: hosts, SSH keys, a feed of agents and
shells grouped by workspace, and a full-screen terminal per pane. This repository is at the commit
the design is rebuilt from. Read `docs/specs/SSH.md`, `docs/specs/AUT.md`, `docs/specs/NAV.md` and
`app/lib/src/design_system/*.dart` (the existing design system).

Goal: rebuild the product's NAV mockup as one consistent studio design model under `design/`, and
change nothing outside `design/`. The mockup has 57 states; it was drawn by hand and is inconsistent
(dozens of type styles, spacing values off any scale). The rebuilt model must have at most the 7 type
roles, every spacing on the scale, each entity drawn only through its views, a status never by color
alone, one dismissal control per dismissible overlay and none in a non-dismissible one, and
`studio check` must end with zero error finding.

Input, read-only, outside the repository (read access is granted):

- The mockup, split by state: `{{STATES}}/<STATE ID>.html` is the markup of one state, `{{STATES}}/product.css`
  the mockup's stylesheet (the `.phone` element is the screen; `data-theme` and `data-vp` on the root
  switch theme and viewport), `{{STATES}}/index.json` lists every state with its route, kind, viewport,
  label, summary and rules. Do not read the whole of NAV.html.
- Pictures of every state of the mockup, dark theme, at its viewport: `{{BEFORE}}/<STATE ID>.png`.

Settings (the art director writes them in `design/studio.json` right after `studio init`):
`minTarget` 48 (the dense controls of the mockup grow to 48; no exception), locale `en`, and the extra
viewports `landscape` (width 844, height 390) and `tablet` (width 1024, height 768).

Fonts: Inter (400, 500, 600, 700) and JetBrains Mono (400, 500, 600, 700) from `app/assets/fonts/`
(`Inter-Regular.ttf`, `-Medium`, `-SemiBold`, `-Bold`; `JetBrainsMonoNL-*.ttf`), with their licenses
`OFL-Inter.txt` and `OFL-JetBrainsMono.txt`. The tokens worker that writes `type.json` copies them
into `design/fonts/` (relative paths from the repository root: `cp app/assets/fonts/<file> design/fonts/<file>`) and maps each weight in `$extensions.studio.fontFiles`.

Brownfield: `studio init --extract app/lib/src/design_system`, then read `design/extract/debt.md`. The
tokens and the component contracts come from the design system (extracted, corrected only to pass
the checks). The palette of the mockup is the product's: use the mockup's dark and light colors
(`product.css`, `:root[data-theme=...]`) where the Dart theme differs.

Pages: one page per route path, ids kebab-case, features `hosts`, `keys`, `feed`. Each mockup state
becomes a state of its page with the SAME id; the pages, their routes and states:

{{PAGES}}

Entities: host, key, agent, shell, workspace, pane. Every record shown in a mockup state comes from
the entities' fixtures (3 or more typical records each, taken from the mockup's own sample data);
entity data reaches a page only through the entity views.

The states with a viewport other than phone are drawn at that viewport (`viewports` on the state).
States that `states-required` asks for and the mockup lacks are added as `<PAGE ID UPPERCASE>-LOADING`,
`-EMPTY` and `-ERROR`.

Fidelity, a sixth step after the pages: for every one of the 57 states, `studio render` it and run
`studio:visual-critic` on the rebuilt state's picture (`design/.render/<STATE>.dark.375.png`,
`.landscape.` or `.tablet.` for those states; render both themes) together with the mockup's picture
`{{BEFORE}}/<STATE>.png`, 3 states per call, calls in parallel, asking it to list content, actions and
states of the mockup that the rebuild dropped (at most 10 findings per call). Restore each dropped item
through the owning page worker (or the kit or entities worker), once. What cannot be restored, because
the model forbids it (a raw length, a non-48 target, an off-scale value, a non-entity text, a hover
detail), is a deviation: write each one as a proposed decision in `design/DESIGN.md`
`(proposed) Deviation: <what the mockup shows, what the model shows, why> [state:<ID>]`.

Budget: this run may take up to 90 minutes; the skill's 50 minutes do not apply. Commit each step as
the skill says. End with: the list of proposed decisions, the findings left, the deviations, and the
time each page worker took.
