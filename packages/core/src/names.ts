import { FILES } from './model.js';

function pointerSegments(pointer: string): string[] {
  return pointer
    .split('/')
    .slice(1)
    .map((s) => s.replaceAll('~1', '/').replaceAll('~0', '~'));
}

function appendPath(path: string[], descendants: string[]): string {
  // Only the structural keys are elided. The next segment after `slots` is always a name.
  const rest = descendants.values();
  for (const segment of rest) {
    if (segment === 'slots') {
      const slot = rest.next();
      if (!slot.done) path.push(slot.value);
    } else if (segment !== 'children') path.push(segment);
  }
  return path.join('.');
}

/** A node's name in `data-studio-node`: its id, or its path (FND §2.7), such as `list.0.2`. */
export function nodeName(origin: { file: string; pointer: string }, id?: string): string {
  if (id !== undefined) return id;
  const segments = pointerSegments(origin.pointer);
  const descendants = segments.slice(3);
  if (origin.file === FILES.layout) {
    return appendPath(['layout', ...segments.slice(1, 3)], descendants);
  }
  if (origin.file === FILES.entities) {
    const [entity, , view] = segments;
    return appendPath(['entity', entity ?? '', view ?? ''], descendants);
  }
  if (segments[0] === 'states') return appendPath(['overlay'], descendants);
  return appendPath(segments.slice(1, 3), descendants);
}

/** The path below the view's own name (HOF §5). */
export function nodePathInView(pointer: string): string {
  return appendPath([], pointerSegments(pointer).slice(3));
}
