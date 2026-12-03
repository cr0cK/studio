import type { HistoryCommit, HistoryEntry, HistoryUndo, Snapshot } from './api';

const clock = new Intl.DateTimeFormat('en-US', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const monthDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });

export function historyDate(date: string, now = new Date()): string {
  const at = new Date(date);
  return at.toDateString() === now.toDateString()
    ? `Today ${clock.format(at)}`
    : monthDay.format(at);
}

export function historyOutcome(outcome: HistoryEntry['outcome']) {
  if (outcome === 'accepted') return { icon: '✓', label: outcome };
  if (outcome === 'refused') return { icon: '✕', label: outcome };
  if (outcome === 'abandoned') return { icon: undefined, label: outcome };
}

export function historyPin({ id, component, variant, type, node }: HistoryEntry['pins'][number]) {
  const target = component ? [component, ...Object.values(variant ?? {})].join('.') : type;
  return `Pin ${id} · ${target} · ${node}`;
}

export function historyKey(snapshot: Snapshot | undefined): string {
  return JSON.stringify([
    snapshot?.revision?.head ?? null,
    snapshot?.iteration ? [snapshot.iteration.id, snapshot.iteration.state] : null,
    (snapshot?.recentIterations ?? []).map(({ id, state }) => [id, state]),
  ]);
}

export function historyStateTab({ id, status }: HistoryCommit['states'][number]) {
  return {
    id,
    item: `state:${id}`,
    chip: status === 'added' ? '+ Added' : status === 'removed' ? '− Removed' : undefined,
    status,
  };
}

export function historyUndoButton(undo: HistoryUndo | undefined, connected: boolean) {
  if (!undo?.offered) return undefined;
  const reason = !connected ? 'Reconnecting…' : undo.enabled ? undefined : undo.reason;
  return { disabled: reason !== undefined, reason };
}
