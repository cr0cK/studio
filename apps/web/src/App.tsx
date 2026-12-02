import { useCallback, useState } from 'react';
import { AnnotateButton } from './AnnotationOverlay';
import { pinItem } from './annotations';
import type { Annotation, ModelSnapshot, Snapshot } from './api';
import { Chat, useAnswers } from './Chat';
import { Drawing, SIZES, type Size, type Theme } from './Drawing';
import { useStudio } from './design';

export const TABS = ['Pages', 'Kit', 'Layout'] as const;
const NO_PINS: readonly Annotation[] = [];
export type Tab = (typeof TABS)[number];

/** The banners of LIV §1, §3.8 and §4, from what the server and the stream say. */
export function banners(snapshot: Snapshot | undefined, connected: boolean): string[] {
  const out: string[] = [];
  if (!connected) out.push('Reconnecting…');
  if (!snapshot) return out;
  out.push(...snapshot.warnings);
  if (snapshot.agent.state === 'none') out.push('No art director session');
  if (snapshot.agent.state === 'ended') {
    out.push('The art director session ended. Run studio up again.');
  }
  if (snapshot.delivery === 'failing') {
    out.push('The art director does not receive events: restart with studio up --inbox');
  }
  return out;
}

type Tree = ModelSnapshot['tree'];

function PanelTree({
  tab,
  tree,
  selected,
  select,
}: {
  tab: Tab;
  tree: Tree;
  selected: string | undefined;
  select: (item: string) => void;
}) {
  const button = (item: string, label: string) => (
    <button
      type="button"
      className="tree-item"
      aria-current={item === selected ? 'true' : undefined}
      onClick={() => select(item)}
    >
      {label}
    </button>
  );
  if (tab === 'Layout') {
    return tree.hasLayout ? button('layout', 'App layout') : <p>No layout yet</p>;
  }
  if (tab === 'Kit') {
    return (
      <>
        {tree.kit.length > 0 && (
          <ul aria-label="Components">
            {tree.kit.map(({ name }) => (
              <li key={name}>{button(`kit:${name}`, name)}</li>
            ))}
          </ul>
        )}
        {tree.entities.length > 0 && (
          <ul aria-label="Entities">
            {tree.entities.map(({ name, label }) => (
              <li key={name}>{button(`entity:${name}`, label)}</li>
            ))}
          </ul>
        )}
      </>
    );
  }
  if (tree.features.length === 0) return <p>No page yet</p>;
  return (
    <ul aria-label="Features">
      {tree.features.map((feature) => (
        <li key={feature.name}>
          <div className="feature-name">{feature.name}</div>
          <ul>
            {feature.pages.map((page) => (
              <li key={page.id}>
                <div className="page-name">{page.title}</div>
                <ul>
                  {page.states.map(({ id, label }) => (
                    <li key={id}>{button(`state:${id}`, `${id} ${label}`)}</li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

export function App() {
  const [tab, setTab] = useState<Tab>('Pages');
  const [choice, setChoice] = useState<string>();
  const [size, setSize] = useState<Size>('1280');
  const [theme, setTheme] = useState<Theme>('light');
  const [extra, setExtra] = useState('');
  const { snapshot, connected, design } = useStudio();
  const model = design?.model;
  const tree = model?.tree;
  const states = tree?.features.flatMap(({ pages }) => pages.flatMap(({ states }) => states)) ?? [];
  const state = states.find(({ id }) => choice === `state:${id}`);
  const chosenExists =
    state ||
    (choice === 'layout' && tree?.hasLayout) ||
    tree?.kit.some(({ name }) => choice === `kit:${name}`) ||
    tree?.entities.some(({ name }) => choice === `entity:${name}`);
  if (model && choice !== undefined && !chosenExists) setChoice(undefined);
  const selected = chosenExists
    ? choice
    : states[0]
      ? `state:${states[0].id}`
      : tree?.hasLayout
        ? 'layout'
        : undefined;
  const activeState = state ?? (selected?.startsWith('state:') ? states[0] : undefined);
  const extraChoices = (activeState?.viewports ?? Object.keys(model?.viewports ?? {})).filter(
    (id) => model && Object.hasOwn(model.viewports, id),
  );
  const viewport = extraChoices.includes(extra) ? extra : '';
  const errors = model?.errors ?? [];
  const revision = selected && design ? Math.max(design.all, design.items.get(selected) ?? 0) : 0;
  const agent = snapshot?.agent.state;
  const chatOff = !connected || agent === 'none' || agent === 'ended' || agent === undefined;
  const answers = useAnswers(chatOff);
  const [unattached, setUnattached] = useState<ReadonlySet<number>>(new Set());
  const reportPins = useCallback((resolved: readonly number[], orphaned: readonly number[]) => {
    setUnattached((current) => {
      if (resolved.every((id) => !current.has(id)) && orphaned.every((id) => current.has(id))) {
        return current;
      }
      const next = new Set(current);
      for (const id of resolved) next.delete(id);
      for (const id of orphaned) next.add(id);
      return next;
    });
  }, []);
  const pins = snapshot?.annotations ?? NO_PINS;
  const drawable = new Set([
    ...states.map(({ id }) => `state:${id}`),
    ...(tree?.hasLayout ? ['layout'] : []),
    ...(tree?.kit.map(({ name }) => `kit:${name}`) ?? []),
    ...(tree?.entities.map(({ name }) => `entity:${name}`) ?? []),
  ]);
  const orphaned = pins.filter((pin) => {
    if (pin.iteration !== null) return false;
    const item = pinItem(pin);
    return (
      unattached.has(pin.id) || (!!tree && errors.length === 0 && !!item && !drawable.has(item))
    );
  });

  function choose(item: string) {
    setChoice(item);
    setExtra('');
  }

  return (
    <div className="studio">
      <header className="studio-header">
        <strong>{model?.product ?? snapshot?.product ?? 'studio'}</strong>
        <span>{snapshot ? (snapshot.branch ?? 'detached HEAD') : ''}</span>
        <div className="drawing-controls">
          <fieldset className="segments" aria-label="Size class">
            {[...SIZES, { id: 'all', label: 'All' }].map(({ id, label }) => (
              <button
                key={id}
                type="button"
                aria-pressed={id === size && viewport === ''}
                onClick={() => {
                  setSize(id as Size);
                  setExtra('');
                }}
              >
                {label}
              </button>
            ))}
          </fieldset>
          <select
            aria-label="Extra viewport"
            value={viewport}
            disabled={extraChoices.length === 0}
            onChange={(event) => setExtra(event.target.value)}
          >
            <option value="">Extra viewport</option>
            {extraChoices.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
          <fieldset className="segments" aria-label="Theme">
            {(['light', 'dark'] as const).map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={value === theme}
                onClick={() => setTheme(value)}
              >
                {value === 'light' ? 'Light' : 'Dark'}
              </button>
            ))}
          </fieldset>
        </div>
        <span className="connection">{connected ? 'Connected' : 'Reconnecting…'}</span>
      </header>
      <div>
        {banners(snapshot, connected).map((text) => (
          <p key={text} role="status" className="banner">
            {text}
          </p>
        ))}
      </div>
      <main>
        <nav className="design-tree" aria-label="Design model">
          <fieldset className="segments" aria-label="Design tabs">
            {TABS.map((t) => (
              <button key={t} type="button" aria-pressed={t === tab} onClick={() => setTab(t)}>
                {t}
              </button>
            ))}
          </fieldset>
          {tree && model?.stage && <PanelTree {...{ tab, tree, selected }} select={choose} />}
        </nav>
        <section className="canvas" aria-label="Canvas">
          {errors.length > 0 && (
            <div className="banner design-errors" role="status">
              <strong>design/ has errors</strong>
              <ul>
                {[...new Map(errors.map((error) => [JSON.stringify(error), error]))].map(
                  ([key, { file, message }]) => (
                    <li key={key}>
                      {file} — {message}
                    </li>
                  ),
                )}
              </ul>
            </div>
          )}
          {selected && model ? (
            <Drawing
              item={selected}
              size={size}
              extra={viewport}
              viewports={model.viewports}
              theme={theme}
              revision={revision}
              valid={errors.length === 0}
              annotations={{
                enabled: !chatOff && snapshot?.revision != null,
                revision: snapshot?.revision,
                pins,
                asks: snapshot?.annotationAsks,
                answers,
                reportPins,
              }}
              navigate={(id) => {
                if (!states.some((state) => state.id === id)) return;
                setTab('Pages');
                choose(`state:${id}`);
              }}
            />
          ) : (
            <>
              <AnnotateButton disabled />
              {model && errors.length === 0 && <p className="empty-drawing">Nothing to draw yet</p>}
            </>
          )}
        </section>
        <Chat items={snapshot?.chat ?? []} disabled={chatOff} {...{ answers, orphaned }} />
      </main>
    </div>
  );
}
