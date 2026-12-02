import { renderToString } from 'react-dom/server';
import { expect, test } from 'vitest';
import { App, banners, TABS } from './App';
import type { Snapshot } from './api';
import { Chat } from './Chat';

test('renders the three tabs', () => {
  const html = renderToString(<App />);
  for (const tab of [...TABS, 'Chat', 'Activity', 'Findings']) expect(html).toContain(tab);
  expect(html).not.toContain('History');
});

const snapshot = (over: Partial<Snapshot> = {}): Snapshot => ({
  product: 'Acme',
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
  ...over,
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
