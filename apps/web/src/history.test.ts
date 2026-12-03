import { expect, test } from 'vitest';
import type { Iteration, Snapshot } from './api';
import {
  historyDate,
  historyKey,
  historyOutcome,
  historyPin,
  historyStateTab,
  historyUndoButton,
} from './history';

test('formats dates relative to the local day', () => {
  const now = new Date(2026, 11, 2, 20);
  expect(historyDate(new Date(2026, 11, 2, 10, 42).toISOString(), now)).toBe('Today 10:42');
  expect(historyDate(new Date(2026, 11, 2, 0, 5).toISOString(), now)).toBe('Today 00:05');
  expect(historyDate(new Date(2026, 11, 1, 23).toISOString(), now)).toBe('Dec 1');
});

test('labels outcomes and pin targets', () => {
  expect(historyOutcome('accepted')).toEqual({ icon: '✓', label: 'accepted' });
  expect(historyOutcome('refused')).toEqual({ icon: '✕', label: 'refused' });
  expect(historyOutcome('abandoned')).toEqual({ icon: undefined, label: 'abandoned' });
  expect(historyOutcome(null)).toBeUndefined();
  const pin = { id: 1, type: 'action', node: 'bar.search', comment: 'Make it larger' };
  expect(historyPin(pin)).toBe('Pin 1 · action · bar.search');
  expect(historyPin({ ...pin, component: 'IconButton', variant: { tone: 'ghost' } })).toBe(
    'Pin 1 · IconButton.ghost · bar.search',
  );
});

test('refreshes for changes to HEAD, the open iteration, and recent outcomes', () => {
  const iteration: Iteration = {
    id: 3,
    state: 'working',
    snapshot: null,
    request: 'Taller buttons',
    summary: null,
    started: '2026-12-02T10:00:00Z',
    ready: null,
  };
  const recent = { ...iteration, id: 2, state: 'accepted' } as const;
  const snapshot: Snapshot = {
    product: 'Acme',
    feature: null,
    branch: 'main',
    warnings: [],
    agent: { state: 'connected', mode: 'channel' },
    delivery: 'ok',
    chat: [],
    annotations: [],
    annotationAsks: {},
    revision: { head: 'a', dirty: true },
    iteration,
    recentIterations: [recent],
    dirtyDesign: null,
    findings: { snapshot: null, outdated: false, findings: [] },
    references: [],
  };
  const key = historyKey(snapshot);
  const updated = (patch: Partial<Snapshot>) => historyKey({ ...snapshot, ...patch });
  expect(updated({ warnings: ['Waiting'], iteration: { ...iteration, summary: 'Buttons' } })).toBe(
    key,
  );
  expect(updated({ revision: { head: 'a', dirty: false } })).toBe(key);
  expect(updated({ revision: { head: 'b', dirty: true } })).not.toBe(key);
  expect(updated({ iteration: { ...iteration, id: 4 } })).not.toBe(key);
  expect(updated({ iteration: { ...iteration, state: 'ready' } })).not.toBe(key);
  expect(updated({ iteration: null })).not.toBe(key);
  expect(updated({ recentIterations: [{ ...recent, id: 1 }] })).not.toBe(key);
  expect(updated({ recentIterations: [{ ...recent, state: 'refused' }] })).not.toBe(key);
  expect(updated({ recentIterations: [] })).not.toBe(key);
});

test('derives frame items and chips from touched states', () => {
  const state = { id: 'hosts-list#EMPTY', label: 'Empty' };
  expect(historyStateTab({ ...state, status: 'added' })).toMatchObject({
    item: 'state:hosts-list#EMPTY',
    chip: '+ Added',
  });
  expect(historyStateTab({ ...state, status: 'removed' }).chip).toBe('− Removed');
  expect(historyStateTab({ ...state, status: 'changed' }).chip).toBeUndefined();
});

test('uses the server availability and gives reconnecting priority', () => {
  expect(historyUndoButton({ offered: false }, false)).toBeUndefined();
  expect(historyUndoButton(undefined, true)).toBeUndefined();
  expect(historyUndoButton({ offered: true, enabled: true }, true)).toEqual({
    disabled: false,
    reason: undefined,
  });
  const reason = 'Undo is unavailable while an iteration runs.';
  const unavailable = { offered: true, enabled: false, reason } as const;
  expect(historyUndoButton(unavailable, true)).toEqual({ disabled: true, reason });
  expect(historyUndoButton(unavailable, false)).toEqual({
    disabled: true,
    reason: 'Reconnecting…',
  });
});
