import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnnotateButton, type AnnotationControls, AnnotationOverlay } from './AnnotationOverlay';
import { annotationKey, type DrawingContext, isLiveDrawing, sizeClassOf } from './annotations';
import type { Iteration, ModelSnapshot, Side } from './api';
import type { Preview } from './Findings';

export const SIZES = [
  { label: 'Compact', id: '375', width: 375, height: 812 },
  { label: 'Medium', id: '768', width: 768, height: 1024 },
  { label: 'Expanded', id: '1280', width: 1280, height: 800 },
] as const;
export type Size = (typeof SIZES)[number]['id'] | 'all';
export type Theme = 'light' | 'dark';

interface Viewport {
  id: string;
  width: number;
  height: number;
  label: string;
}

interface DrawingProps {
  item: string;
  size: Size;
  extra: string;
  viewports: ModelSnapshot['viewports'];
  theme: Theme;
  revision: number;
  valid: boolean;
  navigate: (id: string) => void;
  annotations: AnnotationControls;
  history?: { commit: string; viewports: Record<Side, ModelSnapshot['viewports']> };
  review?:
    | {
        id: Iteration['id'];
        snapshot: Iteration['snapshot'];
        side: Side;
        onFrameLoad: (viewport: string, snapshot: string | null | undefined) => void;
      }
    | undefined;
}

function pathFor(item: string): string {
  if (item === 'layout') return '/draw/layout';
  const colon = item.indexOf(':');
  return `/draw/${item.slice(0, colon)}/${encodeURIComponent(item.slice(colon + 1))}`;
}

function dimensions(viewport: Viewport) {
  const frame = sizeClassOf(viewport.width) === 'compact' ? 72 : 0;
  return { width: viewport.width + frame, height: viewport.height + frame };
}

const GAP = 16;

export function frameIds(size: Size, extra: string): readonly string[] {
  return extra ? [extra] : size === 'all' ? SIZES.map(({ id }) => id) : [size];
}

export function Drawing({
  item,
  size,
  extra,
  viewports,
  theme,
  revision,
  valid,
  navigate,
  annotations,
  review,
  history,
}: DrawingProps) {
  const region = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [annotating, setAnnotating] = useState(false);

  const encoded = encodeURIComponent(item);
  const path = history
    ? `/draw/history/${history.commit}`
    : review
      ? `/draw/iteration/${review.id}/${review.side}/${encoded}`
      : pathFor(item);
  const enabled = annotations.enabled && isLiveDrawing(path);
  const mode = enabled && annotating;
  const toggle = useCallback(() => setAnnotating((active) => !active), []);
  const close = useCallback(() => setAnnotating(false), []);
  const all = !history && size === 'all' && extra === '';
  const compared = all || !!history;
  const extraSize = viewports[extra];
  const requestedSize = history && size === 'all' ? '375' : size;
  const view = extraSize
    ? [{ id: extra, label: extra, ...extraSize }]
    : SIZES.filter(({ id }) => frameIds(requestedSize, extra).includes(id));
  const frames: { viewport: Viewport; side?: Side }[] = view.flatMap((viewport) =>
    history
      ? (['before', 'after'] as const).map((side) => ({
          viewport: { ...viewport, ...history.viewports[side][extra] },
          side,
        }))
      : [{ viewport }],
  );

  useEffect(() => {
    const element = region.current;
    if (!element || !compared) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0));
    setWidth(element.clientWidth);
    observer.observe(element);
    return () => observer.disconnect();
  }, [compared]);

  useEffect(() => {
    if (!enabled) {
      setAnnotating(false);
      return;
    }
    return listenForAnnotationKeys(document, toggle, close);
  }, [enabled, toggle, close]);

  const total = frames.reduce((sum, { viewport }) => sum + dimensions(viewport).width, 0);
  const gaps = GAP * (frames.length - 1);
  const scale = compared && width > 0 ? Math.min(1, Math.max(1, width - gaps) / total) : 1;
  return (
    <>
      <AnnotateButton active={mode} disabled={!enabled} toggle={toggle} />
      <div className="drawing-region" ref={region}>
        <div className="drawings" style={{ gap: GAP }}>
          {frames.map(({ viewport, side }) => {
            const query = new URLSearchParams({ viewport: viewport.id, theme });
            if (review) query.set('snapshot', review.snapshot ?? '');
            const url = `${side ? `${path}/${side}/${encoded}` : path}?${query}`;
            const { width, height } = dimensions(viewport);
            const Container = side ? 'figure' : 'div';
            const label = side === 'before' ? 'Before' : 'After';
            return (
              <Container className="drawing" key={url} style={{ width: width * scale }}>
                {side && <figcaption className="drawing-label">{label}</figcaption>}
                {all && <span className="drawing-label">{viewport.label}</span>}
                <Frame
                  {...{
                    url,
                    width,
                    height,
                    scale,
                    revision,
                    annotations,
                    mode,
                    enabled,
                    toggle,
                    close,
                  }}
                  navigate={history ? noop : navigate}
                  valid={!review && !history && valid}
                  onFrameLoad={
                    review ? (snapshot) => review.onFrameLoad(viewport.id, snapshot) : undefined
                  }
                  {...{ item, theme }}
                  viewportWidth={viewport.width}
                  all={all}
                  title={side ? label : viewport.label}
                />
              </Container>
            );
          })}
        </div>
      </div>
    </>
  );
}

const noop = () => {};

export function PreviewDrawing({
  preview,
  back,
  annotations,
}: {
  preview: Preview;
  back: () => void;
  annotations: AnnotationControls;
}) {
  const { href, title, width, height } = preview;
  return (
    <>
      <div className="preview-toolbar">
        <strong>{title}</strong>
        <button type="button" onClick={back}>
          Back to canvas
        </button>
      </div>
      <AnnotateButton disabled />
      <div className="drawing-region">
        <div className="drawings">
          <div className="drawing diagnostic-drawing" style={{ width }}>
            <Frame
              url={href}
              {...{ title, width, height, annotations }}
              scale={1}
              revision={0}
              valid={false}
              navigate={noop}
              item=""
              theme="light"
              viewportWidth={width}
              all={false}
              mode={false}
              enabled={false}
              toggle={noop}
              close={noop}
            />
          </div>
        </div>
      </div>
    </>
  );
}

export function listenForAnnotationKeys(
  doc: Pick<Document, 'addEventListener' | 'removeEventListener'>,
  toggle: () => void,
  close: () => void,
  enabled = () => true,
  other?: (event: KeyboardEvent) => void,
): () => void {
  const keydown = (event: KeyboardEvent) => {
    if (!annotationKey(event, toggle, close, enabled())) other?.(event);
  };
  const options = { capture: true };
  doc.addEventListener('keydown', keydown, options);
  return () => doc.removeEventListener('keydown', keydown, options);
}

interface FrameProps {
  url: string;
  width: number;
  height: number;
  scale: number;
  title: string;
  revision: number;
  valid: boolean;
  navigate: (id: string) => void;
  item: string;
  theme: Theme;
  viewportWidth: number;
  all: boolean;
  annotations: AnnotationControls;
  mode: boolean;
  enabled: boolean;
  toggle: () => void;
  close: () => void;
  onFrameLoad?: ((snapshot: string | null | undefined) => void) | undefined;
}

function Frame({
  url,
  width,
  height,
  scale,
  title,
  revision,
  valid,
  navigate,
  item,
  theme,
  viewportWidth,
  all,
  annotations,
  mode,
  enabled,
  toggle,
  close,
  onFrameLoad,
}: FrameProps) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState<{ doc: Document }>();
  const drawn = useRef(revision);
  const [, redraw] = useState(0);
  const latest = useRef({ navigate, mode, enabled, toggle, close, onFrameLoad });
  latest.current = { navigate, mode, enabled, toggle, close, onFrameLoad };
  const context = useMemo<DrawingContext>(
    () => ({ item, theme, width: viewportWidth, all }),
    [item, theme, viewportWidth, all],
  );

  function load() {
    const doc = iframe.current?.contentDocument;
    if (doc?.URL === 'about:blank') return;
    setLoaded(doc ? { doc } : undefined);
    const marker = doc?.querySelector<HTMLMetaElement>('meta[name="studio-snapshot"]');
    onFrameLoad?.(marker ? marker.content || null : undefined);
  }

  useEffect(() => {
    if (!loaded) return;
    const { doc } = loaded;
    const win = doc.defaultView;
    const live = isLiveDrawing(new URL(doc.URL).pathname);
    const follow = (event: Event) => {
      const element = (event.target as Element | null)?.closest?.('[data-studio-to], a[href]');
      if (!element) return;
      event.preventDefault();
      const state = element.getAttribute('data-studio-to');
      if (state && event.type !== 'auxclick' && !(live && latest.current.mode)) {
        latest.current.navigate(state);
      }
    };
    doc.addEventListener('click', follow, true);
    doc.addEventListener('auxclick', follow, true);
    const removeKeys = listenForAnnotationKeys(
      doc,
      () => latest.current.toggle(),
      () => latest.current.close(),
      () => live && latest.current.enabled && !!doc.querySelector('.studio-screen'),
      (event) => {
        if (event.key === 'Enter') follow(event);
      },
    );
    function detach() {
      removeKeys();
      doc.removeEventListener('click', follow, true);
      doc.removeEventListener('auxclick', follow, true);
      win?.removeEventListener('pagehide', unload);
    }
    function unload() {
      latest.current.onFrameLoad?.(undefined);
      detach();
      setLoaded((current) => (current === loaded ? undefined : current));
    }
    win?.addEventListener('pagehide', unload);
    return detach;
  }, [loaded]);

  useEffect(() => {
    if (!loaded || !valid || revision <= drawn.current) return;
    const { doc } = loaded;
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) return;
        const next = new DOMParser().parseFromString(await res.text(), 'text/html');
        if (controller.signal.aborted || iframe.current?.contentDocument !== doc) return;
        const win = doc.defaultView;
        const x = win?.scrollX ?? 0;
        const y = win?.scrollY ?? 0;
        for (const style of doc.head.querySelectorAll('style')) style.remove();
        doc.head.append(...next.head.querySelectorAll('style'));
        doc.documentElement.lang = next.documentElement.lang;
        doc.title = next.title;
        doc.body.replaceChildren(...next.body.childNodes);
        win?.scrollTo(x, y);
        drawn.current = revision;
        redraw((n) => n + 1);
      } catch {
        // A failed refresh leaves the previous drawing in place.
      }
    })();
    return () => controller.abort();
  }, [loaded, revision, url, valid]);

  const doc = loaded?.doc;
  const root =
    doc && isLiveDrawing(new URL(doc.URL).pathname)
      ? doc.querySelector('.studio-screen')
      : undefined;
  return (
    <div className="drawing-viewport" ref={frame} style={{ height: height * scale }}>
      <div className="drawing-frame">
        <iframe
          ref={iframe}
          title={`${title} drawing`}
          sandbox="allow-same-origin"
          src={url}
          onLoad={load}
          style={{ width, height, transform: `scale(${scale})` }}
        />
      </div>
      {doc && root && (
        <AnnotationOverlay controls={annotations} {...{ doc, root, context, mode, scale, frame }} />
      )}
    </div>
  );
}
