import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { Activity } from './Activity';
import type { CheckpointItem, Finding, Iteration } from './api';
import { CheckpointCard, Markdown } from './Checkpoint';
import { diagnostic, FindingList, FindingsPanel } from './Findings';
import { DirtyDesignCard, IterationCard } from './Iteration';

const started = '2026-12-02T10:00:00Z';
const ready = '2026-12-02T10:00:14Z';
const controls = { openPreview: () => {}, selectItem: () => {} };
const finding: Finding = {
  check: 'touch-target',
  severity: 'error',
  message: 'Button is too small',
  file: 'design/pages/home/overview.json',
  page: 'overview',
  state: 'OVERVIEW',
  width: 360,
  theme: 'light',
  fixture: 'long',
  nodes: ['toolbar.button'],
};
const iteration: Iteration = {
  id: 8,
  state: 'ready',
  request: 'Update the toolbar',
  summary: 'Toolbar ready',
  snapshot: 'a'.repeat(40),
  started,
  ready,
};

function card(
  overrides: Partial<Iteration> = {},
  options: { reviewed?: boolean; ended?: boolean } = {},
) {
  const { reviewed = true, ended = false } = options;
  return renderToStaticMarkup(
    <IterationCard
      iteration={{ ...iteration, ...overrides }}
      reviewed={reviewed}
      connected
      agentAvailable={!ended}
      sessionEnded={ended}
      findingControls={controls}
      findings={{ snapshot: iteration.snapshot, outdated: false, findings: [finding] }}
      reviewControls={<span>Before / After</span>}
    />,
  );
}

function decision(html: string, label: string) {
  return html.match(new RegExp(`<button[^>]*>${label}</button>`))?.[0];
}

test('ready decisions are enabled after the reviewed snapshot is drawn, including after the agent ends', () => {
  const waiting = card({}, { reviewed: false });
  expect(waiting).toContain('Before / After');
  expect(decision(waiting, 'Accept')).toContain('disabled');
  expect(decision(waiting, 'Refuse')).toContain('disabled');
  const reviewed = card({}, { ended: true });
  expect(decision(reviewed, 'Accept')).toContain('class="primary"');
  for (const action of ['Accept', 'Refuse', 'Abandon'])
    expect(decision(reviewed, action)).not.toContain('disabled');
});

test('accepting and refusing lock decisions and only a restore error offers Retry', () => {
  for (const state of ['accepting', 'refusing'] as const) {
    const html = card({ state });
    expect(html).toContain(`>${state}</span>`);
    expect(decision(html, 'Accept')).toContain('disabled');
    expect(decision(html, 'Refuse')).toContain('disabled');
    expect(decision(html, 'Retry')).toBeUndefined();
  }
  const error = { code: 'git', message: 'git clean: permission denied' };
  const failedRestore = card({ state: 'refusing', error }, { ended: true });
  expect(failedRestore).toContain(error.message);
  expect(decision(failedRestore, 'Accept')).toContain('disabled');
  expect(decision(failedRestore, 'Refuse')).toContain('disabled');
  expect(decision(failedRestore, 'Retry')).not.toContain('disabled');
  expect(decision(failedRestore, 'Abandon')).not.toContain('disabled');
  const failedCommit = card({ error: { code: 'git', message: 'git update-ref: lock failed' } });
  expect(failedCommit).toContain('git update-ref: lock failed');
  expect(decision(failedCommit, 'Accept')).not.toContain('disabled');
});

test('failed shows the art director message, findings, and a comment for Retry', () => {
  const failed = { state: 'failed', summary: 'Two checks still fail' } as const;
  const html = card(failed);
  expect(html).toContain(failed.summary);
  expect(html).toContain(finding.message);
  expect(html).toContain('aria-label="Retry comment"');
  expect(decision(html, 'Retry')).not.toContain('disabled');
  expect(decision(html, 'Abandon')).not.toContain('disabled');
  expect(decision(card(failed, { ended: true }), 'Retry')).toContain('disabled');
});

test('changed since review locks decisions and a moved baseline leaves only Abandon', () => {
  const error = { code: 'changed-since-review', message: 'design/ changed since review' };
  const stale = card({ state: 'working', error });
  expect(stale).toContain(error.message);
  expect(decision(stale, 'Accept')).toContain('disabled');
  expect(decision(stale, 'Refuse')).toContain('disabled');
  expect(decision(stale, 'Abandon')).toBeUndefined();
  const moved = card({ baselineMoved: true, error });
  expect(moved).toContain('The branch or design/ in HEAD moved.');
  expect(decision(moved, 'Abandon')).toBeDefined();
  for (const action of ['Accept', 'Refuse', 'Retry'])
    expect(decision(moved, action)).toBeUndefined();
});

test('an unfinished plan can be abandoned after the session ends', () => {
  for (const state of ['planned', 'working'] as const) {
    expect(decision(card({ state }), 'Abandon')).toBeUndefined();
    expect(decision(card({ state }, { ended: true }), 'Abandon')).not.toContain('disabled');
  }
});

test('dirty design lists changed files and offers Discard only with a commit', () => {
  const dirty = { files: ['design/IA.md'], iteration: null, canDiscard: true };
  const html = renderToStaticMarkup(<DirtyDesignCard dirty={dirty} disabled={false} />);
  expect(html).toContain('design/IA.md');
  expect(decision(html, 'Commit')).toBeDefined();
  expect(decision(html, 'Discard')).toBeDefined();
  const unborn = renderToStaticMarkup(
    <DirtyDesignCard dirty={{ ...dirty, canDiscard: false }} disabled={false} />,
  );
  expect(decision(unborn, 'Discard')).toBeUndefined();
});

const ia: CheckpointItem['checkpoint'] = {
  id: 4,
  iteration: 8,
  step: 'IA',
  active: true,
  artifacts: [
    { label: 'Information architecture', path: 'design/IA.md', href: '/draw/checkpoint/4/1' },
  ],
};

test('IA shows its Markdown artifact and both decisions, disabled after session end', () => {
  const openDirection = () => {};
  const html = renderToStaticMarkup(
    <CheckpointCard item={ia} disabled={false} {...{ openDirection }} />,
  );
  expect(html).toContain('Checkpoint · IA');
  expect(html).toContain('design/IA.md');
  expect(decision(html, 'Accept')).toBeDefined();
  expect(decision(html, 'Refuse')).toBeDefined();
  const ended = renderToStaticMarkup(<CheckpointCard item={ia} disabled {...{ openDirection }} />);
  expect(decision(ended, 'Accept')).toContain('disabled');
  expect(decision(ended, 'Refuse')).toContain('disabled');
  const markdown = renderToStaticMarkup(
    <Markdown
      source={
        '# Routes\n\n- **Notes**\n- `Overview`\n\n| Route | Binding |\n| --- | --- |\n| `/notes` | Notes |\n\n<script>alert(1)</script>'
      }
    />,
  );
  expect(markdown).toContain('<h4>Routes</h4>');
  expect(markdown).toContain('<li><strong>Notes</strong></li><li><code>Overview</code></li>');
  expect(markdown).toContain('<th scope="col">Route</th>');
  expect(markdown).toContain('<td><code>/notes</code></td>');
  expect(markdown).toContain('&lt;script&gt;');
  expect(markdown).not.toContain('<script>');
});

test('Direction shows each preview and Choose action, with Refuse and no Accept', () => {
  const item: CheckpointItem['checkpoint'] = {
    ...ia,
    step: 'Direction',
    artifacts: [
      {
        label: 'Editorial',
        path: 'design/directions/1.html',
        href: '/draw/direction/1',
        choice: 1,
      },
      { label: 'Studio', path: 'design/directions/2.html', href: '/draw/direction/2', choice: 2 },
    ],
  };
  const html = renderToStaticMarkup(
    <CheckpointCard item={item} disabled={false} openDirection={() => {}} />,
  );
  expect(html).toContain('href="/draw/direction/1"');
  expect(html).toContain('href="/draw/direction/2"');
  expect(html).toContain('aria-label="Choose Editorial"');
  expect(html).toContain('aria-label="Choose Studio"');
  expect(decision(html, 'Refuse')).toBeDefined();
  expect(decision(html, 'Accept')).toBeUndefined();
});

test('findings show an outdated report, locations after messages, and diagnostic links', () => {
  const preview = diagnostic(finding);
  expect(preview).toMatchObject({ width: 360, height: 812 });
  const html = renderToStaticMarkup(
    <FindingsPanel
      result={{ snapshot: iteration.snapshot, outdated: true, findings: [finding] }}
      controls={controls}
    />,
  );
  expect(html).toContain('Outdated');
  expect(html).toContain(
    '/draw/diagnostic?page=overview&amp;state=OVERVIEW&amp;width=360&amp;theme=light&amp;fixture=long&amp;node=toolbar.button',
  );
  expect(html.indexOf(finding.message)).toBeLessThan(html.indexOf('360 · Light · long'));
  const empty = renderToStaticMarkup(
    <FindingsPanel
      result={{ snapshot: null, outdated: false, findings: [], noChange: true }}
      controls={controls}
    />,
  );
  expect(empty).toContain('No change to check');
  const named = { ...finding, width: 1000, viewport: 'laptop' };
  expect(diagnostic(named, { laptop: { width: 1000, height: 611 } })).toMatchObject({
    width: 1000,
    height: 611,
  });
});

test('a finding without a state shows its file and pointer with a model selection', () => {
  const tree = {
    features: [],
    kit: [],
    entities: [{ name: 'note', label: 'Note' }],
    hasLayout: false,
  };
  const item: Finding = {
    check: 'schema',
    severity: 'error',
    message: 'Invalid label',
    file: 'design/entities.json',
    pointer: '/note/label',
  };
  const html = renderToStaticMarkup(
    <FindingList items={[item]} controls={{ ...controls, tree }} />,
  );
  expect(html).toContain('<button type="button" class="finding">');
  expect(html).toContain('design/entities.json · /note/label');
  expect(html).not.toContain('/draw/diagnostic');
});

test('activity shows the plan, worker states, error counts, timestamps and time to ready', () => {
  const html = renderToStaticMarkup(
    <Activity
      iterations={[
        {
          ...iteration,
          plan: { level: 'page', targets: ['overview'], reason: 'Touch targets' },
          activity: [
            { worker: 'state', file: 'design/one.json', state: 'running', at: started },
            { worker: 'page', file: 'design/two.json', state: 'passed', at: ready },
            { worker: 'kit', file: 'design/three.json', state: 'failed', at: ready, errors: 2 },
          ],
        },
      ]}
    />,
  );
  for (const text of [
    'Time to ready · 14 s',
    'Level',
    'Targets',
    'overview',
    'Touch targets',
    'design/one.json',
    'design/two.json',
    'design/three.json',
    '>running<',
    '>passed<',
    '>failed<',
    '2 errors',
    `dateTime="${ready}"`,
  ])
    expect(html).toContain(text);
});
