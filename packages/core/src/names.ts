/** A node's name in `data-studio-node`: its id, or its path (FND §2.7), such as `list.0.2`. */
export function nodeName(origin: { file: string; pointer: string }, id?: string): string {
  if (id !== undefined) return id;
  const segments = origin.pointer
    .split('/')
    .slice(1)
    .map((s) => s.replaceAll('~1', '/').replaceAll('~0', '~'));
  const keep = (list: string[]) => list.filter((s) => s !== 'children' && s !== 'slots');
  if (origin.file === 'design/layout/app.json') {
    return ['layout', ...keep(segments.slice(1))].join('.');
  }
  if (origin.file === 'design/entities.json') {
    const [entity, , view, ...rest] = segments;
    return ['entity', entity, view, ...keep(rest)].join('.');
  }
  if (segments[0] === 'states') {
    // `/states/<i>/overlay[/<k>]...`: the overlay roots of a state.
    return ['overlay', ...keep(segments.slice(3))].join('.');
  }
  return keep(segments.slice(1)).join('.');
}
