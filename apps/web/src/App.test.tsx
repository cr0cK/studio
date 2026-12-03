import { renderToString } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { App, banners, featureSelection, panelAfterKey, TABS } from './App';
import type { ModelSnapshot, Snapshot } from './api';
import { Chat } from './Chat';
import { useStudio } from './design';

vi.mock('./design', { spy: true });
afterEach(() => vi.mocked(useStudio).mockReset());

test('renders the design tabs and the studio panels', () => {
  const html = renderToString(<App />);
  for (const tab of [...TABS, 'Chat', 'References', 'Activity', 'Findings', 'History']) {
    expect(html).toContain(tab);
  }
  expect(html).toContain('aria-controls="panel-References"');
  expect(html).toContain('aria-labelledby="tab-References" hidden=""');
  expect(html).toContain('aria-controls="panel-History"');
  expect(html).toContain('aria-labelledby="tab-History" hidden=""');
});

test('keyboard navigation visits all five studio panels and wraps around', () => {
  expect(panelAfterKey('Chat', 'ArrowRight')).toBe('References');
  expect(panelAfterKey('References', 'ArrowRight')).toBe('Activity');
  expect(panelAfterKey('Activity', 'ArrowLeft')).toBe('References');
  expect(panelAfterKey('References', 'ArrowLeft')).toBe('Chat');
  expect(panelAfterKey('Chat', 'ArrowLeft')).toBe('History');
  expect(panelAfterKey('Findings', 'ArrowRight')).toBe('History');
  expect(panelAfterKey('History', 'ArrowRight')).toBe('Chat');
  expect(panelAfterKey('References', 'Home')).toBe('Chat');
  expect(panelAfterKey('References', 'End')).toBe('History');
});

const snapshot = (over: Partial<Snapshot> = {}): Snapshot => ({
  product: 'Acme',
  feature: null,
  branch: 'main',
  warnings: [],
  agent: { state: 'connected', mode: 'channel' },
  delivery: 'ok',
  chat: [],
  annotations: [],
  annotationAsks: {},
  revision: null,
  iteration: null,
  recentIterations: [],
  dirtyDesign: null,
  findings: { snapshot: null, outdated: false, findings: [] },
  references: [],
  ...over,
});

const model: ModelSnapshot = {
  version: 1,
  product: 'Acme',
  stage: 'pages',
  tree: {
    features: [
      {
        name: 'home',
        pages: [
          { id: 'home', title: 'Home', states: [{ id: 'HOME', label: 'Default', viewports: [] }] },
        ],
      },
      {
        name: 'settings',
        pages: [
          {
            id: 'general',
            title: 'General',
            states: [
              { id: 'SETTINGS', label: 'Default', viewports: [] },
              { id: 'SETTINGS-EDIT', label: 'Editing', viewports: [] },
            ],
          },
          {
            id: 'privacy',
            title: 'Privacy',
            states: [{ id: 'PRIVACY', label: 'Default', viewports: [] }],
          },
        ],
      },
    ],
    kit: [],
    entities: [],
    hasLayout: false,
  },
  viewports: {},
  errors: [],
};

function renderSnapshot(feature: Snapshot['feature']) {
  vi.mocked(useStudio).mockReturnValue({
    snapshot: snapshot({ feature }),
    connected: true,
    design: { model, all: 0, items: new Map() },
    reloadSnapshot: async () => {},
  });
  return renderToString(<App />);
}

test('the initial active feature selects the first state of its first page', () => {
  const html = renderSnapshot('settings');
  expect(html).toContain('aria-current="true">SETTINGS Default</button>');
  expect(html).toContain('src="/draw/state/SETTINGS?');
});

test('an identical active feature leaves a later manual choice alone', () => {
  const current = snapshot({ feature: 'settings' });
  const applied = featureSelection(model.tree, current.feature, undefined);
  expect(applied).toEqual({ feature: 'settings', item: 'state:SETTINGS' });

  expect(featureSelection(model.tree, current.feature, applied?.feature)).toBeUndefined();
});

test('a different active feature requests a new selection', () => {
  expect(featureSelection(model.tree, snapshot({ feature: 'home' }).feature, 'settings')).toEqual({
    feature: 'home',
    item: 'state:HOME',
  });
});

test('an active feature can select later when its first page appears', () => {
  const { tree } = model;
  const feature = snapshot({ feature: 'settings' }).feature;
  const pending = { ...tree, features: [{ name: 'settings', pages: [] }] };
  expect(featureSelection(undefined, feature, 'home')).toBeUndefined();
  expect(featureSelection(pending, feature, 'home')).toBeUndefined();
  expect(featureSelection(tree, feature, 'home')).toEqual({
    feature: 'settings',
    item: 'state:SETTINGS',
  });
});

test('a null active feature keeps the default selection', () => {
  const html = renderSnapshot(null);
  expect(html).toContain('aria-current="true">HOME Default</button>');
  expect(html).toContain('src="/draw/state/HOME?');
});

test('banners: reconnecting, no session, ended session, undelivered events, warnings', () => {
  expect(banners(undefined, false)).toEqual(['Reconnecting…']);
  expect(banners(snapshot(), true)).toEqual([]);
  expect(banners(snapshot(), false)).toEqual(['Reconnecting…']);
  expect(banners(snapshot({ agent: { state: 'none', mode: 'channel' } }), true)).toEqual([
    'No art director session',
  ]);
  expect(banners(snapshot({ agent: { state: 'ended', mode: 'channel' } }), true)).toEqual([
    'The art director session ended. Run studio up again.',
  ]);
  expect(banners(snapshot({ delivery: 'failing' }), true)).toEqual([
    'The art director does not receive events: restart with studio up --inbox',
  ]);
  expect(banners(snapshot({ warnings: ['HEAD is detached'] }), true)).toEqual(['HEAD is detached']);
});

test('the chat shows messages in order, a question with its options, and is disabled with no session', () => {
  const answers = { pending: new Set<number>(), failed: new Set<number>(), send: () => {} };
  const chat: Snapshot['chat'] = [
    { n: 1, at: '2026-12-02T10:00:00Z', from: 'owner', kind: 'message', text: 'Bigger buttons' },
    { n: 2, at: '2026-12-02T10:00:05Z', from: 'agent', kind: 'reply', text: 'On it.' },
    {
      n: 3,
      at: '2026-12-02T10:00:06Z',
      from: 'agent',
      kind: 'ask',
      text: 'Which size?',
      options: ['Large', 'Small'],
      answer: { text: 'Large', at: '2026-12-02T10:00:09Z' },
    },
  ];
  const html = renderToString(
    <Chat items={chat} disabled={false} answers={answers} orphaned={[]} />,
  );
  expect(html.indexOf('Bigger buttons')).toBeLessThan(html.indexOf('On it.'));
  expect(html.indexOf('On it.')).toBeLessThan(html.indexOf('Which size?'));
  expect(html).toContain('Large');
  expect(html).toContain('Answered: ');
  const disabled = renderToString(<Chat items={[]} disabled answers={answers} orphaned={[]} />);
  expect(disabled).toMatch(/<input[^>]*disabled/);
});
