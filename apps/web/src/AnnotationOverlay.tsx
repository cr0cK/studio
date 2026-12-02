import { type CSSProperties, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import {
  annotationElement,
  annotationLabel,
  annotationTarget,
  type DrawingContext,
  pinElement,
  placePins,
} from './annotations';
import { type Annotation, type AnnotationTarget, post, type Revision, type Snapshot } from './api';
import { type AnswerControls, Question } from './Chat';

export interface AnnotationControls {
  enabled: boolean;
  revision: Revision | null | undefined;
  pins: readonly Annotation[];
  asks: Snapshot['annotationAsks'] | undefined;
  answers: AnswerControls;
  reportPins: (resolved: readonly number[], orphaned: readonly number[]) => void;
}

export function AnnotateButton({
  active = false,
  disabled,
  toggle,
}: {
  active?: boolean;
  disabled: boolean;
  toggle?: () => void;
}) {
  return (
    <div className="annotation-toolbar">
      <button
        type="button"
        aria-keyshortcuts="A"
        aria-pressed={active}
        disabled={disabled}
        onClick={toggle}
      >
        Annotate <kbd>A</kbd>
      </button>
      {active && (
        <small>
          <kbd>Esc</kbd> leaves annotation mode
        </small>
      )}
    </div>
  );
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const PIN_SIZE = 24;

function relativeBox(element: Element, scale: number): Box {
  const box = element.getBoundingClientRect();
  return {
    left: box.left * scale,
    top: box.top * scale,
    right: box.right * scale,
    bottom: box.bottom * scale,
  };
}

function visible(box: Box, bounds: Box): boolean {
  return (
    box.right > bounds.left &&
    box.bottom > bounds.top &&
    box.left < bounds.right &&
    box.top < bounds.bottom
  );
}

function visibleFrame(frame: HTMLElement, region: HTMLElement): Box {
  const origin = frame.getBoundingClientRect();
  const pane = region.getBoundingClientRect();
  const left = pane.left + region.clientLeft - origin.left;
  const top = pane.top + region.clientTop - origin.top;
  return {
    left: Math.max(0, left),
    top: Math.max(0, top),
    right: Math.min(frame.clientWidth, left + region.clientWidth),
    bottom: Math.min(frame.clientHeight, top + region.clientHeight),
  };
}

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value));
}

function popoverStyle(anchor: Box, frame: HTMLElement, region: HTMLElement): CSSProperties {
  const origin = frame.getBoundingClientRect();
  const view = region.getBoundingClientRect();
  const width = Math.max(0, Math.min(300, region.clientWidth - 16));
  const top = view.top - origin.top + 8;
  const bottom = view.top + region.clientHeight - origin.top - 8;
  const start = clamp(anchor.bottom + 10, top, bottom);
  const end = clamp(anchor.top - 10, top, bottom);
  const below = bottom - start;
  const above = end - top;
  return {
    width,
    left: clamp(
      anchor.left,
      view.left - origin.left + 8,
      view.left - origin.left + region.clientWidth - width - 8,
    ),
    ...(below >= 200 || below >= above
      ? { top: start, maxHeight: below }
      : { bottom: origin.height - end, maxHeight: above }),
  };
}

interface Draft {
  element: Element;
  target: AnnotationTarget;
  revision: Revision;
}

function Popover({
  style,
  label,
  children,
  close,
}: {
  style: CSSProperties;
  label: string;
  children: ReactNode;
  close: () => void;
}) {
  return (
    <section className="annotation-popover" aria-label={label} style={style}>
      <div className="annotation-popover-heading">
        <strong>{label}</strong>
        <button type="button" className="popover-close" aria-label="Close" onClick={close}>
          ×
        </button>
      </div>
      {children}
    </section>
  );
}

function CommentBox({
  draft,
  disabled,
  close,
}: {
  draft: Draft;
  disabled: boolean;
  close: () => void;
}) {
  const [comment, setComment] = useState('');
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const active = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, []);

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled || active.current || comment.trim() === '') return;
        active.current = true;
        setSending(true);
        setFailed(false);
        void post('/api/annotate', { ...draft.target, revision: draft.revision, comment }).then(
          (ok) => {
            if (ok) close();
            else {
              active.current = false;
              setSending(false);
              setFailed(true);
            }
          },
        );
      }}
    >
      <textarea
        ref={input}
        aria-label="Annotation comment"
        placeholder="What should change?"
        value={comment}
        disabled={disabled || sending}
        maxLength={20000}
        onChange={(event) => setComment(event.target.value)}
      />
      <button
        className="annotation-send"
        type="submit"
        disabled={disabled || sending || !comment.trim()}
      >
        Send annotation
      </button>
      {failed && <p role="alert">Couldn’t send the annotation.</p>}
    </form>
  );
}

export function Pin({
  pin,
  open,
  toggle,
  style,
}: {
  pin: Annotation;
  open: boolean;
  toggle: () => void;
  style?: CSSProperties;
}) {
  return (
    <button
      type="button"
      className="annotation-pin"
      style={style}
      title={pin.comment}
      aria-label={`Pin ${pin.id}${pin.queued ? ', Queued' : ''}`}
      aria-expanded={open}
      onClick={toggle}
    >
      <span className="pin-number">{pin.id}</span>
      {pin.queued && <span className="pin-queued">Queued</span>}
    </button>
  );
}

interface OverlayProps {
  doc: Document;
  root: Element;
  context: DrawingContext;
  controls: AnnotationControls;
  mode: boolean;
  scale: number;
  frame: React.RefObject<HTMLDivElement | null>;
}

export function AnnotationOverlay({
  doc,
  root,
  context,
  controls,
  mode,
  scale,
  frame,
}: OverlayProps) {
  const [hover, setHover] = useState<{ element: Element; target: AnnotationTarget }>();
  const [draft, setDraft] = useState<Draft>();
  const [selected, setSelected] = useState<number>();
  const [dismissed, setDismissed] = useState<number>();
  const [, remeasure] = useState(0);
  const latest = useRef({ controls, context });
  latest.current = { controls, context };
  const { pins, reportPins, asks, answers } = controls;

  // In-place redraws replace the drawing's root while keeping its document and listeners.
  const placement = useMemo(() => placePins(root, pins, context), [root, pins, context]);
  useEffect(() => {
    reportPins(
      placement.attached.map(({ pin }) => pin.id),
      placement.orphaned,
    );
  }, [placement, reportPins]);

  useEffect(() => {
    if (!mode) return;
    const win = doc.defaultView;
    const html = doc.documentElement;
    function inspect(event: PointerEvent) {
      const element = annotationElement(event.target);
      const target = element && annotationTarget(element, latest.current.context);
      setHover((now) =>
        element && target ? (now?.element === element ? now : { element, target }) : undefined,
      );
    }
    function leave() {
      setHover(undefined);
    }
    function select(event: MouseEvent) {
      event.preventDefault();
      event.stopImmediatePropagation();
      const element = annotationElement(event.target);
      const target = element && annotationTarget(element, latest.current.context);
      const revision = latest.current.controls.revision;
      if (element && target && revision) {
        setDraft((current) =>
          current?.element === element ? current : { element, target, revision },
        );
      }
    }
    doc.addEventListener('pointermove', inspect);
    html.addEventListener('pointerleave', leave);
    // Intercept before the drawing's state links and native controls can activate.
    win?.addEventListener('click', select, true);
    function detach() {
      doc.removeEventListener('pointermove', inspect);
      html.removeEventListener('pointerleave', leave);
      win?.removeEventListener('click', select, true);
      win?.removeEventListener('pagehide', detach);
    }
    win?.addEventListener('pagehide', detach);
    return detach;
  }, [doc, mode]);

  useEffect(() => {
    if (!mode) {
      setHover(undefined);
      setDraft(undefined);
    }
  }, [mode]);

  useEffect(() => {
    const host = frame.current;
    const region = host?.closest('.drawing-region');
    if (!host) return;
    const win = doc.defaultView;
    const fonts = doc.fonts;
    const update = () => remeasure((n) => n + 1);
    const observer = new ResizeObserver(update);
    observer.observe(host);
    observer.observe(doc.body);
    if (region) observer.observe(region);
    doc.addEventListener('scroll', update, true);
    doc.addEventListener('load', update, true);
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    fonts?.addEventListener('loadingdone', update);
    update();
    function detach() {
      observer.disconnect();
      doc.removeEventListener('scroll', update, true);
      doc.removeEventListener('load', update, true);
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
      fonts?.removeEventListener('loadingdone', update);
      win?.removeEventListener('pagehide', detach);
    }
    win?.addEventListener('pagehide', detach);
    return detach;
  }, [doc, frame]);

  const host = frame.current;
  const region = host?.closest<HTMLElement>('.drawing-region');
  if (!host || !region) return null;
  const { clientWidth: width, clientHeight: height } = host;
  const bounds = visibleFrame(host, region);
  const pinsFit = bounds.right - bounds.left >= PIN_SIZE && bounds.bottom - bounds.top >= PIN_SIZE;
  const outline =
    mode && hover?.element.isConnected ? relativeBox(hover.element, scale) : undefined;
  const visiblePins = placement.attached.flatMap(({ pin, element }) => {
    const box = relativeBox(element, scale);
    return pinsFit && visible(box, bounds) ? [{ pin, box, element }] : [];
  });
  const latestAsk = visiblePins
    .flatMap(({ pin }) => asks?.[pin.id] ?? [])
    .sort((a, b) => b.n - a.n)[0];
  const automatic = latestAsk?.n !== dismissed ? latestAsk?.annotation : undefined;
  const open = selected ?? automatic;
  const activePin = visiblePins.find(({ pin }) => pin.id === open);
  const draftAnchor =
    mode && draft
      ? draft.element.isConnected
        ? draft.element
        : pinElement(root.querySelectorAll('[data-studio-node]'), draft.target, context.item)
      : undefined;
  const closePin = () => {
    setSelected(undefined);
    setDismissed(latestAsk?.n);
  };
  const offsets = new Map<Element, number>();

  return (
    <div className="annotation-layer">
      {outline && hover && visible(outline, { left: 0, top: 0, right: width, bottom: height }) && (
        <div
          className="annotation-outline"
          style={{
            left: Math.max(0, outline.left),
            top: Math.max(0, outline.top),
            width: Math.min(width, outline.right) - Math.max(0, outline.left),
            height: Math.min(height, outline.bottom) - Math.max(0, outline.top),
          }}
        >
          <span>{annotationLabel(hover.target)}</span>
        </div>
      )}
      {visiblePins.map(({ pin, box, element }) => {
        const offset = offsets.get(element) ?? 0;
        offsets.set(element, offset + 1);
        const left = clamp(box.left, bounds.left, bounds.right - PIN_SIZE);
        return (
          <Pin
            key={pin.id}
            pin={pin}
            open={open === pin.id && !draft}
            toggle={() => {
              if (open === pin.id) closePin();
              else setSelected(pin.id);
            }}
            style={{
              left,
              top: clamp(box.top + offset * (PIN_SIZE + 1), bounds.top, bounds.bottom - PIN_SIZE),
              // Keep the queued label inside the pane too when the button is wider than its marker.
              translate: `min(0px, calc(${bounds.right - left}px - 100%)) 0`,
            }}
          />
        );
      })}
      {mode && draft && (
        <Popover
          label={annotationLabel(draft.target)}
          style={popoverStyle(
            draftAnchor
              ? relativeBox(draftAnchor, scale)
              : { top: 0, bottom: 0, left: 0, right: 0 },
            host,
            region,
          )}
          close={() => setDraft(undefined)}
        >
          <CommentBox
            key={JSON.stringify(draft.target)}
            draft={draft}
            disabled={!controls.enabled}
            close={() => setDraft((current) => (current === draft ? undefined : current))}
          />
        </Popover>
      )}
      {(!mode || !draft) && activePin && (
        <Popover
          label={`Pin ${activePin.pin.id}`}
          style={popoverStyle(activePin.box, host, region)}
          close={closePin}
        >
          <p>{activePin.pin.comment}</p>
          {(asks?.[activePin.pin.id] ?? []).map((item) => (
            <Question key={item.n} item={item} disabled={!controls.enabled} answers={answers} />
          ))}
        </Popover>
      )}
    </div>
  );
}
