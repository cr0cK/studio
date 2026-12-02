import { useEffect, useRef, useState } from 'react';
import type { ModelSnapshot } from './api';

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
}

function pathFor(item: string): string {
  if (item === 'layout') return '/draw/layout';
  const colon = item.indexOf(':');
  return `/draw/${item.slice(0, colon)}/${encodeURIComponent(item.slice(colon + 1))}`;
}

function dimensions(viewport: Viewport) {
  const frame = viewport.width < 600 ? 72 : 0;
  return { width: viewport.width + frame, height: viewport.height + frame };
}

const GAP = 16;

export function Drawing({
  item,
  size,
  extra,
  viewports,
  theme,
  revision,
  valid,
  navigate,
}: DrawingProps) {
  const region = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const compared = size === 'all' && extra === '';
  const extraSize = viewports[extra];
  const frames = extraSize
    ? [{ id: extra, label: extra, ...extraSize }]
    : compared
      ? SIZES
      : SIZES.filter(({ id }) => id === size);

  useEffect(() => {
    const element = region.current;
    if (!element || !compared) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0));
    setWidth(element.clientWidth);
    observer.observe(element);
    return () => observer.disconnect();
  }, [compared]);

  const total = frames.reduce((sum, viewport) => sum + dimensions(viewport).width, 0);
  const scale = compared && width > 0 ? Math.min(1, Math.max(1, width - GAP * 2) / total) : 1;
  return (
    <div className="drawing-region" ref={region}>
      <div className="drawings" style={{ gap: GAP }}>
        {frames.map((viewport) => {
          const url = `${pathFor(item)}?viewport=${encodeURIComponent(viewport.id)}&theme=${theme}`;
          const { width, height } = dimensions(viewport);
          return (
            <div className="drawing" key={url} style={{ width: width * scale }}>
              {compared && <span className="drawing-label">{viewport.label}</span>}
              <div className="drawing-viewport" style={{ height: height * scale }}>
                <Frame
                  {...{ url, width, height, scale, revision, valid, navigate }}
                  title={viewport.label}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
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
}

function Frame({ url, width, height, scale, title, revision, valid, navigate }: FrameProps) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const attached = useRef(new WeakSet<Document>());
  const [document, setDocument] = useState<Document>();
  const drawn = useRef(revision);
  const navigateTo = useRef(navigate);
  navigateTo.current = navigate;

  function loaded() {
    const doc = iframe.current?.contentDocument;
    if (!doc || doc.URL === 'about:blank') return;
    setDocument(doc);
    if (attached.current.has(doc)) return;
    attached.current.add(doc);
    const follow = (event: Event) => {
      const element = (event.target as Element | null)?.closest?.('[data-studio-to], a[href]');
      if (!element) return;
      event.preventDefault();
      const state = element.getAttribute('data-studio-to');
      if (state && event.type !== 'auxclick') navigateTo.current(state);
    };
    doc.addEventListener('click', follow, true);
    doc.addEventListener('auxclick', follow, true);
    doc.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Enter') follow(event);
      },
      true,
    );
  }

  useEffect(() => {
    if (!document || !valid || revision <= drawn.current) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) return;
        const next = new DOMParser().parseFromString(await res.text(), 'text/html');
        if (controller.signal.aborted || iframe.current?.contentDocument !== document) return;
        const win = document.defaultView;
        const x = win?.scrollX ?? 0;
        const y = win?.scrollY ?? 0;
        for (const style of document.head.querySelectorAll('style')) style.remove();
        document.head.append(...next.head.querySelectorAll('style'));
        document.documentElement.lang = next.documentElement.lang;
        document.title = next.title;
        document.body.replaceChildren(...next.body.childNodes);
        win?.scrollTo(x, y);
        drawn.current = revision;
      } catch {
        // A failed refresh leaves the previous drawing in place.
      }
    })();
    return () => controller.abort();
  }, [document, revision, url, valid]);

  return (
    <iframe
      ref={iframe}
      title={`${title} drawing`}
      sandbox="allow-same-origin"
      src={url}
      onLoad={loaded}
      style={{ width, height, transform: `scale(${scale})` }}
    />
  );
}
