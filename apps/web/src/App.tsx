import { useCallback, useState } from 'react';
import { Activity } from './Activity';
import { AnnotateButton } from './AnnotationOverlay';
import { pinItem } from './annotations';
import type { Annotation, ModelSnapshot, Side, Snapshot } from './api';
import { Chat, useAnswers } from './Chat';
import { Drawing, frameIds, PreviewDrawing, SIZES, type Size, type Theme } from './Drawing';
import { useStudio } from './design';
import { type FindingControls, FindingsPanel, type Preview } from './Findings';
import { HistoryComparison, HistoryList } from './HistoryPanel';
import { historyKey } from './history';
import { DirtyDesignCard, IterationCard } from './Iteration';
import { References } from './References';
import { useReview } from './review';
import { useHistory } from './useHistory';

export const TABS = ['Pages', 'Kit', 'Layout'] as const;
const PANELS = ['Chat', 'References', 'Activity', 'Findings', 'History'] as const;
const NO_PINS: readonly Annotation[] = [];
export type Tab = (typeof TABS)[number];

export function panelAfterKey(panel: (typeof PANELS)[number], key: string) {
  if (key === 'Home') return PANELS[0];
  if (key === 'End') return PANELS.at(-1);
  const delta = key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0;
  if (delta) return PANELS[(PANELS.indexOf(panel) + delta + PANELS.length) % PANELS.length];
}

const NO_DIRECTOR = 'No art director session';
const DIRECTOR_ENDED = 'The art director session ended. Run studio up again.';

/** The banners of LIV §1, §3.8 and §4, from what the server and the stream say. */
export function banners(snapshot: Snapshot | undefined, connected: boolean): string[] {
  const out: string[] = [];
  if (!connected) out.push('Reconnecting…');
  if (!snapshot) return out;
  out.push(...snapshot.warnings);
  if (snapshot.agent.state === 'none') out.push(NO_DIRECTOR);
  if (snapshot.agent.state === 'ended') out.push(DIRECTOR_ENDED);
  if (snapshot.delivery === 'failing') {
    out.push('The art director does not receive events: restart with studio up --inbox');
  }
  return out;
}

type Tree = ModelSnapshot['tree'];

export function featureSelection(
  tree: Tree | undefined,
  feature: string | null | undefined,
  appliedFeature: string | undefined,
) {
  if (feature == null || feature === appliedFeature) return;
  const state = tree?.features.find(({ name }) => name === feature)?.pages[0]?.states[0];
  if (state) return { feature, item: `state:${state.id}` };
}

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
  const [panel, setPanel] = useState<(typeof PANELS)[number]>('Chat');
  const [choice, setChoice] = useState<string>();
  const [historyCommit, setHistoryCommit] = useState<string>();
  const [appliedFeature, setAppliedFeature] = useState<string>();
  const [size, setSize] = useState<Size>('1280');
  const [theme, setTheme] = useState<Theme>('light');
  const [extra, setExtra] = useState('');
  const { snapshot, connected, design, reloadSnapshot } = useStudio();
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
  const iteration = snapshot?.iteration ?? undefined;
  const comparing =
    iteration &&
    !iteration.checkpoint &&
    !iteration.baselineMoved &&
    (iteration.state === 'ready' ||
      iteration.state === 'accepting' ||
      iteration.state === 'refusing')
      ? iteration
      : undefined;
  const { identity: reviewId, result: reviewResult, reload } = useReview(comparing, connected);
  const [previousReviewId, setPreviousReviewId] = useState(reviewId);
  if (previousReviewId !== reviewId) {
    setPreviousReviewId(reviewId);
    if (reviewId) setHistoryCommit(undefined);
  }
  const historyGone = useCallback((commit: string) => {
    setHistoryCommit((current) => (current === commit ? undefined : current));
  }, []);
  const history = useHistory(historyCommit, historyKey(snapshot), connected, historyGone);
  const historyEntries = history.entries;
  const historyDetail = history.detail;
  if (
    historyCommit &&
    historyEntries &&
    !historyEntries.some(({ commit }) => commit === historyCommit)
  ) {
    setHistoryCommit(undefined);
  }
  const review = reviewResult?.review;
  const [comparison, setComparison] = useState<{ reviewId: string; side: Side; item?: string }>();
  const [opened, setOpened] = useState<{ preview: Preview; reviewId: string | undefined }>();
  const preview = opened?.reviewId === reviewId ? opened?.preview : undefined;
  const comparisonChoice = comparison?.reviewId === reviewId ? comparison : undefined;
  const touched = review?.states ?? [];
  const firstTouched = touched[0];
  const defaultTouched = touched.find(({ id }) => `state:${id}` === selected) ?? firstTouched;
  const reviewItem =
    review &&
    (comparisonChoice?.item ??
      (defaultTouched ? `state:${defaultTouched.id}` : (selected ?? 'empty')));
  const reviewingTouched = touched.some(({ id }) => `state:${id}` === reviewItem);
  const side = reviewingTouched ? (comparisonChoice?.side ?? 'after') : 'after';
  const reviewState = states.find(({ id }) => reviewItem === `state:${id}`);
  const activeState = state ?? (selected?.startsWith('state:') ? states[0] : undefined);
  const viewports = historyCommit
    ? { ...historyDetail?.viewports.before, ...historyDetail?.viewports.after }
    : review && !preview
      ? { ...review.viewports[side === 'after' ? 'before' : 'after'], ...review.viewports[side] }
      : (model?.viewports ?? {});
  const extraChoices = (
    (historyCommit || (review && side === 'before')
      ? undefined
      : review
        ? reviewState
        : activeState
    )?.viewports ?? Object.keys(viewports)
  ).filter((id) => Object.hasOwn(viewports, id));
  const viewport = extraChoices.includes(extra) ? extra : '';
  const drawingKey =
    !historyCommit && !preview && reviewId && reviewItem
      ? JSON.stringify([reviewId, reviewItem, side, size, viewport, theme])
      : undefined;
  const [frames, setFrames] = useState<{
    key: string | undefined;
    drawn: Map<string, string | null | undefined>;
  }>({ key: undefined, drawn: new Map() });
  if (frames.key !== drawingKey) setFrames({ key: drawingKey, drawn: new Map() });
  const reviewed =
    !!drawingKey &&
    side === 'after' &&
    frames.key === drawingKey &&
    frameIds(size, viewport).every(
      (id) => frames.drawn.has(id) && frames.drawn.get(id) === review?.snapshot,
    );
  const drawingFailed =
    !!drawingKey &&
    frames.key === drawingKey &&
    [...frames.drawn.values()].some(
      (marker) => marker === undefined || (side === 'after' && marker !== review?.snapshot),
    );
  const errors = model?.errors ?? [];
  const revision = selected && design ? Math.max(design.all, design.items.get(selected) ?? 0) : 0;
  const agent = snapshot?.agent.state;
  const chatOffReason = !connected
    ? 'Reconnecting…'
    : agent === 'ended'
      ? DIRECTOR_ENDED
      : agent === 'none' || agent === undefined
        ? NO_DIRECTOR
        : undefined;
  const chatOff = chatOffReason !== undefined;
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

  function setReviewSide(next: Side) {
    if (reviewId) setComparison({ reviewId, side: next, ...(reviewItem && { item: reviewItem }) });
  }

  function choose(item: string) {
    setHistoryCommit(undefined);
    setOpened(undefined);
    setChoice(item);
    if (reviewId) setComparison({ reviewId, side, item });
    setExtra('');
  }

  function selectItem(item: string) {
    setTab(item === 'layout' ? 'Layout' : item.startsWith('state:') ? 'Pages' : 'Kit');
    choose(item);
  }

  // The snapshot can activate a feature before its first page reaches the model.
  const selection = featureSelection(tree, snapshot?.feature, appliedFeature);
  if (selection) {
    setAppliedFeature(selection.feature);
    selectItem(selection.item);
  }

  function openPreview(preview: Preview) {
    setHistoryCommit(undefined);
    setOpened({ preview, reviewId });
  }

  const findingControls: FindingControls = {
    tree,
    viewports: model?.viewports,
    activeHref: preview?.href,
    openPreview,
    selectItem,
  };
  const annotations = {
    enabled: !chatOff && snapshot?.revision != null,
    revision: snapshot?.revision,
    pins,
    asks: snapshot?.annotationAsks,
    answers,
    reportPins,
  };
  const item = reviewItem ?? selected;

  return (
    <div className="studio">
      <header className="studio-header">
        <strong>{model?.product ?? snapshot?.product ?? 'studio'}</strong>
        <span>{snapshot ? (snapshot.branch ?? 'detached HEAD') : ''}</span>
        <div className="drawing-controls">
          <fieldset className="segments" aria-label="Size class" disabled={!!preview}>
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
            disabled={!!preview || extraChoices.length === 0}
            onChange={(event) => setExtra(event.target.value)}
          >
            <option value="">Extra viewport</option>
            {extraChoices.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
          <fieldset className="segments" aria-label="Theme" disabled={!!preview}>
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
          {tree && model?.stage && (
            <PanelTree
              {...{ tab, tree }}
              selected={preview || historyCommit ? undefined : item}
              select={choose}
            />
          )}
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
          {snapshot?.dirtyDesign && (
            <DirtyDesignCard dirty={snapshot.dirtyDesign} disabled={!connected} />
          )}
          {iteration && (
            <IterationCard
              key={iteration.id}
              {...{ iteration, reviewed, connected, findingControls }}
              agentAvailable={!chatOff}
              sessionEnded={agent === 'ended'}
              findings={snapshot?.findings}
              reviewControls={
                !historyCommit &&
                !preview &&
                firstTouched && (
                  <div className="review-switch">
                    <select
                      aria-label="Touched state"
                      value={reviewingTouched ? reviewItem : ''}
                      onChange={(event) => selectItem(event.target.value)}
                    >
                      {!reviewingTouched && (
                        <option value="" disabled>
                          Touched states
                        </option>
                      )}
                      {touched.map(({ id, label }) => (
                        <option key={id} value={`state:${id}`}>
                          {id} {label}
                        </option>
                      ))}
                    </select>
                    <fieldset
                      className="segments"
                      aria-label="Before or After"
                      disabled={!reviewingTouched}
                    >
                      {(['before', 'after'] as const).map((value) => (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={side === value}
                          onClick={() => setReviewSide(value)}
                        >
                          {value === 'before' ? 'Before' : 'After'}
                        </button>
                      ))}
                    </fieldset>
                  </div>
                )
              }
            />
          )}
          {drawingFailed && (
            <div className="banner" role="alert">
              Couldn’t draw the review.{' '}
              <button type="button" onClick={reload}>
                Reload review
              </button>
            </div>
          )}
          {historyCommit ? (
            <HistoryComparison
              key={historyCommit}
              detail={historyDetail}
              error={history.detailError}
              back={() => setHistoryCommit(undefined)}
              reload={history.reload}
              {...{ size, theme, viewports, annotations }}
              extra={viewport}
            />
          ) : preview ? (
            <PreviewDrawing
              key={preview.href}
              {...{ preview, annotations }}
              back={() => setOpened(undefined)}
            />
          ) : comparing && !review ? (
            <div className="empty-drawing">
              {reviewResult?.error ? (
                <>
                  <p role="alert">{reviewResult.error}</p>
                  <button type="button" onClick={reload}>
                    Reload review
                  </button>
                </>
              ) : (
                <p role="status">Loading review…</p>
              )}
            </div>
          ) : item && (review || model) ? (
            <Drawing
              key={drawingKey ?? 'live'}
              {...{ item, size, viewports, theme, revision, annotations }}
              extra={viewport}
              valid={errors.length === 0}
              review={
                review && comparing && drawingKey
                  ? {
                      id: comparing.id,
                      snapshot: review.snapshot,
                      side,
                      onFrameLoad: (id, marker) =>
                        setFrames((current) => {
                          if (current.key !== drawingKey) return current;
                          return { key: drawingKey, drawn: new Map(current.drawn).set(id, marker) };
                        }),
                    }
                  : undefined
              }
              navigate={(id) => {
                if (states.some((state) => state.id === id)) selectItem(`state:${id}`);
              }}
            />
          ) : (
            <>
              <AnnotateButton disabled />
              {model && errors.length === 0 && <p className="empty-drawing">Nothing to draw yet</p>}
            </>
          )}
        </section>
        <aside className="right-panel">
          <div className="panel-tabs" role="tablist" aria-label="Studio panels">
            {PANELS.map((name) => (
              <button
                id={`tab-${name}`}
                key={name}
                type="button"
                role="tab"
                aria-selected={panel === name}
                aria-controls={`panel-${name}`}
                tabIndex={panel === name ? 0 : -1}
                onClick={() => setPanel(name)}
                onKeyDown={(event) => {
                  const next = panelAfterKey(name, event.key);
                  if (!next) return;
                  event.preventDefault();
                  setPanel(next);
                  document.getElementById(`tab-${next}`)?.focus();
                }}
              >
                {name}
              </button>
            ))}
          </div>
          <div
            id="panel-Chat"
            className="panel-body"
            role="tabpanel"
            aria-labelledby="tab-Chat"
            hidden={panel !== 'Chat'}
          >
            <Chat
              items={snapshot?.chat ?? []}
              disabled={chatOff}
              {...{ answers, orphaned }}
              checkpointsDisabled={
                chatOff ||
                !!iteration?.baselineMoved ||
                iteration?.error?.code === 'changed-since-review'
              }
              openDirection={(href, label) =>
                openPreview({ href, title: label, width: 1280, height: 800 })
              }
            />
          </div>
          <div
            id="panel-References"
            className="panel-body"
            role="tabpanel"
            aria-labelledby="tab-References"
            hidden={panel !== 'References'}
          >
            <References
              sets={snapshot?.references}
              disabledReason={chatOffReason}
              onStarted={() => setPanel('Chat')}
              reloadSnapshot={reloadSnapshot}
            />
          </div>
          <div
            id="panel-Activity"
            className="panel-body"
            role="tabpanel"
            aria-labelledby="tab-Activity"
            hidden={panel !== 'Activity'}
          >
            <Activity
              iterations={[
                ...(iteration ? [iteration] : []),
                ...(snapshot?.recentIterations ?? []),
              ]}
            />
          </div>
          <div
            id="panel-Findings"
            className="panel-body"
            role="tabpanel"
            aria-labelledby="tab-Findings"
            hidden={panel !== 'Findings'}
          >
            <FindingsPanel result={snapshot?.findings} controls={findingControls} />
          </div>
          <div
            id="panel-History"
            className="panel-body"
            role="tabpanel"
            aria-labelledby="tab-History"
            hidden={panel !== 'History'}
          >
            <HistoryList
              entries={historyEntries}
              error={history.listError}
              detail={historyDetail}
              selected={historyCommit}
              connected={connected}
              onSelect={(commit) => {
                setOpened(undefined);
                setHistoryCommit(commit);
              }}
              reload={history.reload}
            />
          </div>
        </aside>
      </main>
    </div>
  );
}
