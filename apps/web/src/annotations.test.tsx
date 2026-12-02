import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { AnnotateButton, Pin } from './AnnotationOverlay';
import {
  annotationElement,
  annotationTarget,
  type DrawingContext,
  isLiveDrawing,
  placePins,
} from './annotations';
import type { Annotation, ChatItem } from './api';
import { Chat, Question, sendAnswer } from './Chat';
import { listenForAnnotationKeys } from './Drawing';

// The app's test environment is Node. This fixture implements the DOM reads the overlay uses.
class FixtureElement {
  constructor(
    private readonly attrs: Record<string, string>,
    private readonly parent?: FixtureElement,
  ) {}

  getAttribute(name: string) {
    return this.attrs[name] ?? null;
  }

  closest(selector: string): FixtureElement | null {
    if (this.getAttribute(selector.slice(1, -1)) !== null) return this;
    return this.parent?.closest(selector) ?? null;
  }
}

function row(record: string, fixture = 'typical') {
  return new FixtureElement(
    {
      'data-studio-node': 'note.row',
      'data-studio-type': 'ListItem',
      'data-studio-component': 'ListItem',
      'data-studio-variant': 'kind=primary;density=tight',
      'data-studio-page': '@entity:note',
      'data-studio-state': '@entity:note',
      'data-studio-entity': 'note',
      'data-studio-record': record,
    },
    new FixtureElement({ 'data-studio-fixture': fixture }),
  );
}

function drawing(...nodes: FixtureElement[]) {
  return { querySelectorAll: () => nodes } as unknown as Document;
}

const context: DrawingContext = { item: 'entity:note', width: 410, theme: 'dark', all: false };
const pin: Annotation = {
  id: 1,
  page: null,
  state: null,
  node: 'note.row',
  type: 'ListItem',
  component: 'ListItem',
  variant: { kind: 'primary', density: 'tight' },
  entity: 'note',
  record: 'note-1',
  fixture: 'typical',
  width: 410,
  theme: 'dark',
  revision: { head: null, dirty: true },
  comment: 'Increase the gap',
  queued: true,
  iteration: null,
};

test('reads the closest rendered node and preserves distinct record IDs and variant axes', () => {
  const first = row('note-1');
  const second = row('note-2');
  const button = new FixtureElement({}, first);
  const target = annotationElement(button as unknown as EventTarget);
  expect(target).toBe(first);
  expect(annotationTarget(target as Element, context)).toEqual({
    page: null,
    state: null,
    node: 'note.row',
    type: 'ListItem',
    component: 'ListItem',
    variant: { kind: 'primary', density: 'tight' },
    entity: 'note',
    record: 'note-1',
    fixture: 'typical',
    width: 410,
    theme: 'dark',
  });
  expect(annotationTarget(second as unknown as Element, context)?.record).toBe('note-2');
  expect(annotationTarget(row('note-1', 'long') as unknown as Element, context)?.fixture).toBe(
    'long',
  );
});

test('reads drawing-specific page, state and layout fields', () => {
  const element = new FixtureElement({
    'data-studio-node': 'shell.content',
    'data-studio-type': 'Section',
    'data-studio-page': 'notes',
    'data-studio-state': 'LIST',
  }) as unknown as Element;
  expect(annotationTarget(element, { ...context, item: 'state:LIST' })).toMatchObject({
    page: 'notes',
    state: 'LIST',
  });
  expect(annotationTarget(element, { ...context, item: 'layout' })).toMatchObject({
    page: null,
    state: null,
    layout: true,
  });
  expect(annotationTarget(element, { ...context, item: 'kit:Button' })).toEqual({
    node: 'shell.content',
    type: 'Section',
    page: null,
    state: null,
    width: 410,
    theme: 'dark',
  });
});

test('pins use the exact width or its size class in All, and reattach only to the same record and fixture', () => {
  const before = row('note-1');
  const after = row('note-1');
  const otherRecord = row('note-2');
  const long = row('note-1', 'long');
  expect(placePins(drawing(before), [pin], context).attached[0]?.element).toBe(before);
  const redraw = drawing(otherRecord, long, after);
  const compact = { ...context, width: 375 };
  expect(placePins(redraw, [pin], compact)).toEqual({ attached: [], orphaned: [] });
  expect(placePins(redraw, [pin], { ...compact, all: true }).attached[0]?.element).toBe(after);
  expect(placePins(drawing(otherRecord, long), [pin], context)).toEqual({
    attached: [],
    orphaned: [pin.id],
  });
  expect(placePins(redraw, [{ ...pin, iteration: 3 }], context)).toEqual({
    attached: [],
    orphaned: [],
  });
  expect(placePins(redraw, [pin], { ...context, item: 'entity:folder' })).toEqual({
    attached: [],
    orphaned: [],
  });
  const button = {
    ...pin,
    node: '@kit:Button/design/kit/Button.json#/tree/groups/0',
    entity: undefined,
    record: undefined,
    fixture: undefined,
  };
  const { entity: _entity, record: _record, fixture: _fixture, ...kit } = button;
  expect(placePins(redraw, [kit], { ...context, item: 'kit:Dialog' })).toEqual({
    attached: [],
    orphaned: [],
  });
  expect(placePins(redraw, [kit], { ...context, item: 'kit:Button' }).orphaned).toEqual([pin.id]);
});

const answers = { pending: new Set<number>(), failed: new Set<number>(), send: () => {} };

test('shows queued status on a live pin and the comment with an orphaned pin in Chat', () => {
  expect(renderToStaticMarkup(<Pin pin={pin} open={false} toggle={() => {}} />)).toContain(
    'Queued',
  );
  expect(
    renderToStaticMarkup(<Pin pin={{ ...pin, queued: false }} open={false} toggle={() => {}} />),
  ).not.toContain('Queued');
  const chat = renderToStaticMarkup(
    <Chat items={[]} disabled={false} answers={answers} orphaned={[pin]} />,
  );
  expect(chat).toContain('Orphaned');
  expect(chat).toContain(pin.comment);
});

test('handles A and Escape on a loaded frame document, removes the listener, and guards other drawings', () => {
  const frame = new EventTarget();
  const toggle = vi.fn();
  const close = vi.fn();
  const key = (name: string, fields = {}) =>
    Object.assign(new Event('keydown', { cancelable: true }), { key: name, ...fields });
  let enabled = false;
  const detach = listenForAnnotationKeys(
    frame as unknown as Document,
    toggle,
    close,
    () => enabled,
  );
  frame.dispatchEvent(key('a'));
  expect(toggle).not.toHaveBeenCalled();
  enabled = true;
  expect(frame.dispatchEvent(key('A'))).toBe(false);
  frame.dispatchEvent(key('a', { repeat: true }));
  frame.dispatchEvent(key('a', { ctrlKey: true }));
  expect(toggle).toHaveBeenCalledTimes(1);
  frame.dispatchEvent(key('Escape'));
  expect(close).toHaveBeenCalledTimes(1);
  detach();
  frame.dispatchEvent(key('a'));
  expect(toggle).toHaveBeenCalledTimes(1);
  for (const pathname of [
    '/draw/layout',
    '/draw/state/LIST',
    '/draw/kit/Button',
    '/draw/entity/note',
  ]) {
    expect(isLiveDrawing(pathname)).toBe(true);
  }
  for (const pathname of [
    '/draw/before',
    '/draw/diagnostic',
    '/draw/history/LIST',
    '/draw/direction/0',
  ]) {
    expect(isLiveDrawing(pathname)).toBe(false);
  }
  expect(renderToStaticMarkup(<AnnotateButton disabled />)).toMatch(/<button[^>]*disabled/);
});

test('the first scope answer from either view locks both until the server confirms the answer', async () => {
  const ask: ChatItem = {
    n: 5,
    at: '2026-12-02T10:00:00Z',
    from: 'agent',
    kind: 'ask',
    text: 'Which scope?',
    annotation: pin.id,
    options: ['This element', 'Every primary button'],
  };
  const pending = new Set<number>();
  const finish = { submit: (_ok: boolean) => {} };
  const send = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        finish.submit = resolve;
      }),
  );
  const first = sendAnswer(ask, 'This element', pending, send);
  expect(await sendAnswer(ask, 'Every primary button', pending, send)).toBeUndefined();
  expect(send).toHaveBeenCalledExactlyOnceWith('/api/answer', { ask: 5, answer: 'This element' });
  const waiting = renderToStaticMarkup(
    <Question item={ask} disabled={false} answers={{ ...answers, pending }} />,
  );
  expect(waiting).toMatch(/disabled="" aria-pressed="false">Every primary button/);
  finish.submit(true);
  await expect(first).resolves.toBe(true);
  const confirmed = { ...ask, answer: { text: 'This element', at: ask.at } };
  const pinQuestion = renderToStaticMarkup(
    <Question item={confirmed} disabled={false} answers={answers} />,
  );
  const chat = renderToStaticMarkup(
    <Chat items={[confirmed]} disabled={false} answers={answers} orphaned={[]} />,
  );
  for (const html of [pinQuestion, chat]) {
    expect(html).toMatch(/disabled="" aria-pressed="true">This element/);
    expect(html).toMatch(/disabled="" aria-pressed="false">Every primary button/);
  }
  expect(await sendAnswer(confirmed, 'Every primary button', new Set(), send)).toBeUndefined();
  const failing = vi.fn(async () => false);
  await expect(sendAnswer(ask, 'Free answer', new Set(), failing)).resolves.toBe(false);
  expect(failing).toHaveBeenCalledExactlyOnceWith('/api/answer', { ask: 5, answer: 'Free answer' });
});
