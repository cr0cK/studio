import type { ComponentProps, ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { postReference, type ReferenceItem, type ReferenceSet } from './api';
import { ReferenceCard, ReferenceDialog, References, referencePostFeedback } from './References';

const settings: ReferenceItem = {
  id: 'i1',
  title: 'Settings',
  app: 'Orbit',
  platform: 'iOS',
  sourceUrl: 'https://mobbin.com/screens/settings',
  image: '/api/references/s2/i1/image',
  error: null,
  queued: true,
};
const failed: ReferenceItem = {
  id: 'i2',
  title: 'Account',
  app: 'Paper',
  platform: null,
  sourceUrl: 'https://mobbin.com/screens/account',
  image: null,
  error: 'Download failed',
  queued: false,
};
const sets: ReferenceSet[] = [
  {
    id: 's2',
    query: 'settings screen with toggles',
    at: '2026-12-02T10:48:00Z',
    items: [settings],
  },
  {
    id: 's1',
    query: 'account management',
    at: '2026-12-02T10:20:00Z',
    items: [failed],
  },
];
const noAction = () => {};

function renderReferences(references?: ReferenceSet[]) {
  return renderToStaticMarkup(
    <References sets={references} onStarted={noAction} reloadSnapshot={noAction} />,
  );
}

function imageSources(html: string) {
  return [...html.matchAll(/<img[^>]*\ssrc="([^"]+)"/g)].map((match) => match[1]);
}

afterEach(() => vi.unstubAllGlobals());

test('shows the empty message when there are no sets', () => {
  expect(renderReferences()).toContain('No references yet. Ask the art director for some.');
});

test('shows sets in snapshot order with query, time, thumbnails, and queue status', () => {
  const html = renderReferences(sets);
  expect(html.indexOf('“settings screen with toggles”')).toBeLessThan(
    html.indexOf('“account management”'),
  );
  for (const { at } of sets) {
    const time = new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    expect(html).toContain(`dateTime="${at}">${time}</time>`);
  }
  expect(html).toContain('aria-label="Settings, Orbit"');
  expect(html).toContain('Orbit · iOS');
  expect(html).toContain('>Queued</span>');
  expect(imageSources(html)).toEqual([settings.image]);
  expect(imageSources(html).every((src) => src?.startsWith('/api/references/'))).toBe(true);
});

test('a missing image keeps its title and source link, and its card can still open', () => {
  const onOpen = vi.fn();
  const card = ReferenceCard({ item: failed, onOpen });
  const html = renderToStaticMarkup(card);
  expect(html).toContain('Image unavailable');
  expect(html).toContain('aria-label="Account, Paper"');
  expect(html).toContain('>Account</strong>');
  expect(html).toContain(`href="${failed.sourceUrl}"`);
  const [button] = card.props.children as [ReactElement<ComponentProps<'button'>>];
  const opener = {} as HTMLButtonElement;
  button.props.onClick?.({ currentTarget: opener } as Parameters<
    NonNullable<ComponentProps<'button'>['onClick']>
  >[0]);
  expect(onOpen).toHaveBeenCalledWith(opener);
});

test('the preview uses the studio image and opens the source in a separate tab', () => {
  const html = renderToStaticMarkup(
    <ReferenceDialog item={settings} onClose={noAction} onStart={noAction} />,
  );
  expect(html).toContain('aria-modal="true" aria-labelledby="reference-title"');
  expect(html).toContain('id="reference-title">Settings</h2>');
  expect(imageSources(html)).toEqual([settings.image]);
  expect(html).toContain(`href="${settings.sourceUrl}" target="_blank" rel="noopener noreferrer"`);
  expect(html).toContain('Comment (optional)');
});

test('the preview ignores foreign images and non-HTTPS source links', () => {
  const item = {
    ...failed,
    image: 'https://cdn.example.com/image.png',
    sourceUrl: 'http://example.com',
  };
  const html = renderToStaticMarkup(
    <ReferenceDialog item={item} onClose={noAction} onStart={noAction} />,
  );
  expect(html).toContain('Image unavailable');
  expect(imageSources(html)).toEqual([]);
  expect(html).not.toContain('href=');
});

test('disables submission during a post or without the art director and explains the latter', () => {
  const disabledReason = 'No art director session';
  const props = { item: settings, onClose: noAction, onStart: noAction };
  const unavailable = renderToStaticMarkup(
    <ReferenceDialog {...props} disabledReason={disabledReason} />,
  );
  expect(unavailable).toContain(disabledReason);
  expect(unavailable).toMatch(/<button[^>]*disabled[^>]*>Start from this one/);
  expect(unavailable).toContain('aria-describedby="reference-disabled"');
  const posting = renderToStaticMarkup(<ReferenceDialog {...props} pending />);
  expect(posting).toMatch(/<button[^>]*disabled[^>]*>Start from this one/);
  expect(posting).toContain('<button type="button">Close</button>');
});

test('the native dialog cancel event dismisses the preview', () => {
  const onClose = vi.fn();
  const preview: ReactElement<ComponentProps<'dialog'>> = ReferenceDialog({
    item: settings,
    onClose,
    onStart: noAction,
  });
  const preventDefault = vi.fn();
  const cancel = preview.props.onCancel;
  expect(cancel).toBeDefined();
  cancel?.({ preventDefault } as unknown as Parameters<NonNullable<typeof cancel>>[0]);
  expect(preventDefault).toHaveBeenCalledOnce();
  expect(onClose).toHaveBeenCalledOnce();
});

test.each([
  ['  Keep the switch labels  ', { set: 's2', item: 'i1', comment: 'Keep the switch labels' }],
  [' \n ', { set: 's2', item: 'i1' }],
  [undefined, { set: 's2', item: 'i1' }],
])('posts the requested reference with optional comment %j', async (comment, body) => {
  const fetcher = vi.fn().mockResolvedValue(Response.json({ id: 1 }));
  vi.stubGlobal('fetch', fetcher);
  const selection = { set: 's2', item: 'i1', ...(comment === undefined ? {} : { comment }) };
  expect(await postReference(selection)).toEqual({ ok: true });
  expect(fetcher).toHaveBeenCalledExactlyOnceWith('/api/reference', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
});

test('distinguishes a vanished reference from other server failures', async () => {
  const selection = { set: 's2', item: 'i1' };
  const message = 'Could not revise the checkpoint.';
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ error: { code: 'unknown-reference' } }, { status: 404 }))
    .mockResolvedValueOnce(
      Response.json({ error: { code: 'revision', message } }, { status: 500 }),
    );
  vi.stubGlobal('fetch', fetcher);
  expect(await postReference(selection)).toEqual({ gone: true });
  expect(await postReference(selection)).toEqual({ error: message });
  const html = renderToStaticMarkup(
    <ReferenceDialog item={settings} onClose={noAction} onStart={noAction} error={message} />,
  );
  expect(html).toContain(`role="alert">${message}</p>`);
  expect(html).toContain('Comment (optional)');
});

test('shows a pending post error in the panel if the owner closed the dialog', () => {
  const submitted = {} as HTMLDialogElement;
  const other = {} as HTMLDialogElement;
  const message = 'Could not revise the checkpoint.';
  const result = { error: message };
  expect(referencePostFeedback(result, submitted, null)).toEqual({
    error: { message, inPanel: true },
  });
  expect(referencePostFeedback(result, submitted, submitted)).toEqual({
    error: { message, inPanel: false },
  });
  expect(referencePostFeedback(result, submitted, other)).toBeUndefined();
});
