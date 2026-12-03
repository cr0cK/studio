import { type ComponentProps, useEffect, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { type HistoryCommit, type HistoryEntry, postHistoryUndo } from './api';
import { HistoryComparison, HistoryList, UndoDialog } from './HistoryPanel';

vi.mock('react', { spy: true });

const commit = 'a'.repeat(40);
const revert = 'b'.repeat(40);
const date = '2026-12-02T10:42:00Z';
const entry: HistoryEntry = {
  id: 'iteration:4',
  summary: 'design: taller button',
  date,
  outcome: 'accepted',
  seconds: 41,
  commit,
  kind: 'design',
  iteration: 4,
  pins: [],
};
const detail: HistoryCommit = {
  commit,
  subject: entry.summary,
  date,
  parent: null,
  states: [
    { id: 'hosts-list#EMPTY', label: 'Empty', status: 'added' },
    { id: 'hosts-list#LOADING', label: 'Loading', status: 'removed' },
    { id: 'hosts-list#LOADED', label: 'Loaded', status: 'changed' },
  ],
  more: 2,
  viewports: { before: {}, after: { 'fit wide': { width: 999, height: 700 } } },
  undo: { offered: true, enabled: true },
};
const nothing = () => {};

function list(props: Partial<ComponentProps<typeof HistoryList>> = {}) {
  return renderToStaticMarkup(
    <HistoryList entries={[entry]} connected onSelect={nothing} reload={nothing} {...props} />,
  );
}

test('renders rows in API order with outcome, date, time, pins, and revert labels', () => {
  const html = list({
    selected: commit,
    entries: [
      entry,
      {
        ...entry,
        id: 'iteration:3',
        outcome: 'refused',
        summary: 'Make search larger',
        seconds: 0,
        commit: null,
        kind: null,
        pins: [
          {
            id: 1,
            node: 'bar.search',
            type: 'action',
            component: 'IconButton',
            variant: { tone: 'ghost' },
            comment: 'Larger',
          },
        ],
      },
      {
        ...entry,
        id: 'iteration:2',
        outcome: 'abandoned',
        summary: 'Initial direction',
        seconds: null,
        commit: null,
        kind: null,
        pins: [{ id: 2, node: 'bar.title', type: 'text', comment: 'Change title' }],
      },
      {
        ...entry,
        id: `commit:${revert}`,
        commit: revert,
        outcome: null,
        summary: 'Revert "design: scale"',
        seconds: null,
        kind: 'revert',
        iteration: null,
      },
    ],
  });
  const rows = [...html.matchAll(/<li[^>]*>(.*?)<\/li>/g)].map((match) => match[1]);
  expect(rows).toHaveLength(4);
  expect(rows[0]).toMatch(/<button[^>]*aria-current="true".*✓ .*accepted/);
  expect(rows[0]).toContain(`dateTime="${date}"`);
  expect(rows[0]).toContain('41 s');
  expect(rows[1]).toMatch(/^<div.*✕ .*refused/);
  expect(rows[1]).toContain('Pin 1 · IconButton.ghost · bar.search');
  expect(rows[1]).toContain('0 s');
  expect(rows[2]).toMatch(/^<div.*>abandoned<.*Pin 2 · text · bar.title/);
  expect(rows[3]).toMatch(/^<button.*>Revert<\/span>/);
  expect(rows[3]?.match(/status-chip/g)).toHaveLength(1);
});

test('shows loading, failure with retry, and empty history', () => {
  expect(list({ entries: undefined })).toContain('Loading history…');
  expect(list({ entries: undefined, error: 'History request failed' })).toMatch(
    /role="alert">History request failed.*>Retry<\/button>/,
  );
  expect(list({ entries: [] })).toContain('No history yet');
});

test.each([
  'Undo is unavailable while an iteration runs.',
  'Commit or remove the changes outside design/ first.',
  'This commit changes files outside design/.',
])('describes why Undo is disabled: %s', (reason) => {
  const html = list({
    selected: commit,
    detail: { ...detail, undo: { offered: true, enabled: false, reason } },
  });
  expect(html).toContain(`title="${reason}"`);
  expect(html).toContain('aria-describedby="history-undo-reason"');
  expect(html).toMatch(/<button[^>]*disabled[^>]*>Undo<\/button>/);
  expect(html).toContain(`id="history-undo-reason" class="panel-note">${reason}`);
});

test('only offers Undo on the selected eligible commit and disables it on disconnect', () => {
  expect(list({ selected: commit, detail: { ...detail, undo: { offered: false } } })).not.toContain(
    '>Undo<',
  );
  expect(list({ detail })).not.toContain('>Undo<');
  expect(list({ selected: commit, detail })).toContain('aria-haspopup="dialog">Undo');
  const disconnected = list({ selected: commit, detail, connected: false });
  expect(disconnected).toContain('title="Reconnecting…"');
  expect(disconnected).toMatch(/<button[^>]*disabled[^>]*>Undo<\/button>/);
});

test('refreshes the selected commit’s Undo tooltip as the checkout becomes dirty and clean', async () => {
  const reason = 'Commit or remove the changes outside design/ first.';
  let checkoutUndo = detail.undo;
  const fetcher = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ ...detail, undo: checkoutUndo }),
  );
  const reload = vi.fn();
  const page = { hidden: false };
  vi.stubGlobal('fetch', fetcher);
  vi.stubGlobal('document', page);
  vi.useFakeTimers();

  // The other panel tests render on the server. Run this control’s effect and retain its state
  // across renders so the same selected detail can be exercised without a browser dependency.
  let latest: unknown;
  const effects: Parameters<typeof useEffect>[0][] = [];
  vi.mocked(useEffect).mockImplementation((effect) => effects.push(effect));
  const renderSelected = (selectedDetail = detail) => {
    vi.mocked(useState).mockReturnValueOnce([
      latest,
      (value) => {
        latest = value;
      },
    ]);
    return list({ selected: commit, detail: selectedDetail, reload });
  };

  const cleanup = [];
  try {
    expect(list({ detail, reload })).not.toContain('>Undo<');
    expect(renderSelected()).toContain('aria-haspopup="dialog">Undo');
    for (const effect of effects) cleanup.push(effect());

    checkoutUndo = { offered: true, enabled: false, reason };
    await vi.advanceTimersByTimeAsync(3000);
    expect(renderSelected()).toMatch(/<button[^>]*disabled[^>]*>Undo<\/button>/);
    expect(renderSelected()).toContain(`title="${reason}"`);

    checkoutUndo = detail.undo;
    await vi.advanceTimersByTimeAsync(3000);
    expect(renderSelected()).toContain('aria-haspopup="dialog">Undo');
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      `/api/history/commit?commit=${commit}`,
      `/api/history/commit?commit=${commit}`,
    ]);
    expect(reload).not.toHaveBeenCalled();

    page.hidden = true;
    await vi.advanceTimersByTimeAsync(3000);
    expect(fetcher).toHaveBeenCalledTimes(2);

    page.hidden = false;
    fetcher.mockResolvedValueOnce(new Response(null, { status: 500 }));
    await vi.advanceTimersByTimeAsync(3000);
    expect(renderSelected()).toContain('title="Couldn’t check whether Undo is available."');
    await vi.advanceTimersByTimeAsync(3000);
    expect(renderSelected()).toContain('aria-haspopup="dialog">Undo');

    const iterationReason = 'Undo is unavailable while an iteration runs.';
    expect(
      renderSelected({
        ...detail,
        undo: { offered: true, enabled: false, reason: iterationReason },
      }),
    ).toContain(`title="${iterationReason}"`);

    for (const dispose of cleanup.splice(0)) dispose?.();
    expect(fetcher.mock.lastCall?.[1].signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(fetcher).toHaveBeenCalledTimes(4);
  } finally {
    for (const dispose of cleanup) dispose?.();
    vi.mocked(useEffect).mockReset();
    vi.mocked(useState).mockReset();
    vi.useRealTimers();
  }
});

const dialog = { subject: detail.subject, onClose: nothing, onUndo: nothing };

test('confirms the new reverting commit and cancels via native Escape', () => {
  const onClose = vi.fn();
  const element = UndoDialog({ ...dialog, onClose });
  const html = renderToStaticMarkup(element);
  expect(html).toContain('Undo design: taller button?');
  expect(html).toContain('This adds a new commit reverting these changes.');
  expect(html).toContain('>Cancel</button>');
  expect(html).toContain('class="danger">Undo</button>');
  const cancel = element.props.onCancel as NonNullable<ComponentProps<'dialog'>['onCancel']>;
  const preventDefault = vi.fn();
  cancel({ preventDefault } as unknown as Parameters<typeof cancel>[0]);
  expect(preventDefault).toHaveBeenCalledOnce();
  expect(onClose).toHaveBeenCalledOnce();
});

test('locks Cancel, Undo, and Escape while a post is pending', () => {
  const onClose = vi.fn();
  const element = UndoDialog({ ...dialog, onClose, status: { pending: true } });
  const html = renderToStaticMarkup(element);
  for (const label of ['Cancel', 'Undo']) {
    expect(html).toMatch(new RegExp(`<button[^>]*disabled[^>]*>${label}</button>`));
  }
  const cancel = element.props.onCancel as NonNullable<ComponentProps<'dialog'>['onCancel']>;
  const preventDefault = vi.fn();
  cancel({ preventDefault } as unknown as Parameters<typeof cancel>[0]);
  expect(preventDefault).toHaveBeenCalledOnce();
  expect(onClose).not.toHaveBeenCalled();
});

afterEach(() => vi.unstubAllGlobals());

test('posts the selected commit and reads the new revert commit', async () => {
  const fetcher = vi.fn().mockResolvedValue(Response.json({ commit: revert }));
  vi.stubGlobal('fetch', fetcher);
  expect(await postHistoryUndo(commit)).toEqual({ commit: revert });
  expect(fetcher).toHaveBeenCalledExactlyOnceWith('/api/history/undo', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commit }),
  });
});

test('shows the conflicting files and offers Close, or keeps the form for other errors', async () => {
  const conflict = {
    code: 'undo-conflict',
    message: 'Conflict',
    files: ['design/pages/hosts.json', 'design/data/host.json'],
  };
  const error = { code: 'git', message: 'Commit hook failed.' };
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ error: conflict }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ error }, { status: 500 }));
  vi.stubGlobal('fetch', fetcher);
  for (const expected of [conflict, error]) {
    const result = await postHistoryUndo(commit);
    expect(result).toEqual({ error: expected });
    if (!('error' in result)) throw new Error('Expected undo to fail');
    const html = renderToStaticMarkup(<UndoDialog {...dialog} status={result} />);
    if (expected === conflict) {
      expect(html).toContain('Undo conflicts with later changes. Nothing was changed.');
      for (const file of conflict.files) expect(html).toContain(`<code>${file}</code>`);
      expect(html).toContain('>Close</button>');
      expect(html).not.toContain('>Cancel</button>');
    } else {
      expect(html).toContain(`role="alert">${error.message}</p>`);
      expect(html).toContain('>Cancel</button>');
      expect(html).toContain('>Undo</button>');
    }
  }
});

test('shows the reason when Undo would make no changes', async () => {
  const error = {
    code: 'undo-empty',
    message: 'This commit is already undone. Nothing was changed.',
  };
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error }, { status: 409 })));
  const result = await postHistoryUndo(commit);
  expect(result).toEqual({ error });
  if (!('error' in result)) throw new Error('Expected undo to fail');

  const html = renderToStaticMarkup(<UndoDialog {...dialog} status={result} />);
  expect(html).toContain(`role="alert">${error.message}</p>`);
});

const comparison: ComponentProps<typeof HistoryComparison> = {
  detail,
  back: nothing,
  reload: nothing,
  size: 'all',
  extra: '',
  theme: 'light',
  viewports: detail.viewports.after,
  annotations: {
    enabled: true,
    revision: { head: commit, dirty: false },
    pins: [],
    asks: {},
    answers: { pending: new Set(), failed: new Set(), send: nothing },
    reportPins: nothing,
  },
};

test('shows the affected state chips, total and overflow, with two Compact drawings for All', () => {
  const html = renderToStaticMarkup(<HistoryComparison {...comparison} />);
  expect(html).toContain('5 states touched');
  expect(html).toContain('<code>hosts-list#EMPTY</code><span class="status-chip added">+ Added');
  expect(html).toContain(
    '<code>hosts-list#LOADING</code><span class="status-chip removed">− Removed',
  );
  expect(html).toContain('<code>hosts-list#LOADED</code></button>');
  expect(html).toContain('and 2 more');
  expect(html).toMatch(/<figcaption[^>]*>Before<\/figcaption>/);
  expect(html).toMatch(/<figcaption[^>]*>After<\/figcaption>/);
  expect(html).toMatch(/<button[^>]*disabled[^>]*>Annotate <kbd>A<\/kbd><\/button>/);
  expect([...html.matchAll(/<iframe[^>]*src="([^"]+)"/g)].map((match) => match[1])).toEqual(
    ['before', 'after'].map(
      (side) =>
        `/draw/history/${commit}/${side}/state%3Ahosts-list%23EMPTY?viewport=375&amp;theme=light`,
    ),
  );
});

test('honors extra viewport and theme on each side and keeps the drawing sandbox', () => {
  const html = renderToStaticMarkup(
    <HistoryComparison {...comparison} extra="fit wide" theme="dark" />,
  );
  expect(
    [...html.matchAll(/<iframe[^>]*sandbox="allow-same-origin"[^>]*src="([^"]+)"/g)].map(
      (match) => match[1],
    ),
  ).toEqual(
    ['before', 'after'].map(
      (side) =>
        `/draw/history/${commit}/${side}/state%3Ahosts-list%23EMPTY?viewport=fit+wide&amp;theme=dark`,
    ),
  );
});

test('shows a way back when there are no affected states', () => {
  const html = renderToStaticMarkup(
    <HistoryComparison {...comparison} detail={{ ...detail, states: [], more: 0 }} />,
  );
  expect(html).toContain('No state changed in this commit');
  expect(html).toContain('>Back to canvas</button>');
  expect(html).not.toContain('<iframe');
});
