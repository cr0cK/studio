import type { Annotation, AnnotationTarget } from './api';

const NODE = '[data-studio-node]';

// FND's viewport bands, also used by the static renderer.
export function sizeClassOf(width: number): 'compact' | 'medium' | 'expanded' {
  return width < 600 ? 'compact' : width < 840 ? 'medium' : 'expanded';
}

export interface DrawingContext {
  item: string;
  width: number;
  theme: AnnotationTarget['theme'];
  all: boolean;
}

export function annotationElement(target: EventTarget | null): Element | undefined {
  // A node from the frame belongs to a different realm.
  return (target as Element | null)?.closest?.(NODE) ?? undefined;
}

function read(element: Element, field: string): string | undefined {
  return element.getAttribute(`data-studio-${field}`) ?? undefined;
}

function identity(element: Element, item: string) {
  const entity = read(element, 'entity');
  const record = read(element, 'record');
  const set =
    item.startsWith('entity:') && entity !== undefined && record !== undefined
      ? element.closest('[data-studio-fixture]')?.getAttribute('data-studio-fixture')
      : undefined;
  const fixture: AnnotationTarget['fixture'] =
    set === 'typical' || set === 'long' ? set : undefined;
  return {
    node: read(element, 'node'),
    entity,
    record,
    fixture,
  };
}

export function annotationTarget(
  element: Element,
  { item, width, theme }: DrawingContext,
): AnnotationTarget | undefined {
  const { node, entity, record, fixture } = identity(element, item);
  const type = read(element, 'type');
  if (!node || !type) return undefined;
  const page = item.startsWith('state:') ? read(element, 'page') : null;
  const state = item.startsWith('state:') ? read(element, 'state') : null;
  if (page === undefined || state === undefined) return undefined;
  const component = read(element, 'component');
  const variant = read(element, 'variant');
  return {
    page,
    state,
    ...(item === 'layout' && { layout: true as const }),
    node,
    type,
    ...(component !== undefined && { component }),
    ...(variant && {
      variant: Object.fromEntries(
        variant
          .split(';')
          .filter((pair) => pair.indexOf('=') > 0)
          .map((pair) => {
            const separator = pair.indexOf('=');
            return [pair.slice(0, separator), pair.slice(separator + 1)];
          }),
      ),
    }),
    ...(entity !== undefined && { entity }),
    ...(record !== undefined && { record }),
    ...(fixture && { fixture }),
    width,
    theme,
  };
}

export function annotationLabel({ component, variant, type, node }: AnnotationTarget): string {
  const name = component ? `<${component}>` : type;
  const axes = Object.entries(variant ?? {}).map(([axis, value]) => `${axis}=${value}`);
  return [name, ...axes, node].join(' · ');
}

export function pinFrame(pin: Annotation, { item, width, all }: DrawingContext): boolean {
  if (
    pin.iteration !== null ||
    (all ? sizeClassOf(pin.width) !== sizeClassOf(width) : pin.width !== width)
  ) {
    return false;
  }
  return pinItem(pin) === item;
}

export function pinItem(pin: AnnotationTarget): string | undefined {
  if (pin.state !== null) return `state:${pin.state}`;
  if (pin.layout) return 'layout';
  const end = pin.node.indexOf('/');
  if (end > 0 && (pin.node.startsWith('@kit:') || pin.node.startsWith('@entity:'))) {
    return pin.node.slice(1, end);
  }
  if (pin.entity !== undefined) return `entity:${pin.entity}`;
  if (pin.component !== undefined) return `kit:${pin.component}`;
}

export function isLiveDrawing(pathname: string): boolean {
  return /^\/draw\/(?:layout|(?:state|kit|entity)\/[^/]+|iteration\/\d+\/after\/[^/]+)$/.test(
    pathname,
  );
}

export function pinElement(
  nodes: Iterable<Element>,
  target: AnnotationTarget,
  item: string,
): Element | undefined {
  for (const element of nodes) {
    const { node, entity, record, fixture } = identity(element, item);
    if (
      node === target.node &&
      entity === target.entity &&
      record === target.record &&
      fixture === target.fixture &&
      (target.page === null ||
        (read(element, 'page') === target.page && read(element, 'state') === target.state))
    ) {
      return element;
    }
  }
}

export function placePins(
  root: Pick<ParentNode, 'querySelectorAll'>,
  pins: readonly Annotation[],
  context: DrawingContext,
): { attached: { pin: Annotation; element: Element }[]; orphaned: number[] } {
  const attached: { pin: Annotation; element: Element }[] = [];
  const orphaned: number[] = [];
  const nodes = root.querySelectorAll(NODE);
  for (const pin of pins) {
    if (!pinFrame(pin, context)) continue;
    const element = pinElement(nodes, pin, context.item);
    if (element) attached.push({ pin, element });
    else orphaned.push(pin.id);
  }
  return { attached, orphaned };
}

/** The same shortcut works in the host and in each loaded frame document. */
export function annotationKey(
  event: KeyboardEvent,
  toggle: () => void,
  close: () => void,
  enabled: boolean,
): boolean {
  if (!enabled || event.defaultPrevented || event.isComposing) return false;
  if (event.key === 'Escape') {
    close();
    return true;
  }
  if (
    event.key.toLowerCase() !== 'a' ||
    event.repeat ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    (event.target as Element | null)?.closest?.(
      'input, textarea, select, [contenteditable]:not([contenteditable="false"])',
    )
  ) {
    return false;
  }
  event.preventDefault();
  toggle();
  return true;
}
