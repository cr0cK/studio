import { join } from 'node:path';
import { ApiError, fields, gitId, integer, object, oneOf, text } from './arguments.js';
import { appendLine, readLines } from './store.js';

export interface Annotation {
  id: number;
  page: string | null;
  state: string | null;
  layout?: true;
  node: string;
  type: string;
  component?: string;
  variant?: Record<string, string>;
  entity?: string;
  record?: string;
  fixture?: 'typical' | 'long';
  width: number;
  theme: 'light' | 'dark';
  revision: { head: string | null; dirty: boolean };
  comment: string;
}

/**
 * The page refuses Before, diagnostic and history drawings. The server validates the revision
 * supplied by the live frame, which may precede a redraw.
 */
function annotation(body: Record<string, unknown>, id: number): Annotation {
  fields(body, [
    'page',
    'state',
    'layout',
    'node',
    'type',
    'component',
    'variant',
    'entity',
    'record',
    'fixture',
    'width',
    'theme',
    'revision',
    'comment',
  ]);
  const page = body.page === null ? null : text(body.page, 'page', 256);
  const state = body.state === null ? null : text(body.state, 'state', 256);
  if ((page === null) !== (state === null)) {
    throw new ApiError('invalid-argument', 'page and state must both be set or both be null');
  }
  if (body.layout !== undefined && (body.layout !== true || page !== null)) {
    throw new ApiError('invalid-argument', 'layout must be true and have no page or state');
  }
  const revision = object(body.revision, 'revision');
  fields(revision, ['head', 'dirty']);
  if (typeof revision.dirty !== 'boolean') {
    throw new ApiError('invalid-argument', 'revision.dirty must be a boolean');
  }
  let variant: Annotation['variant'];
  if (body.variant !== undefined) {
    const entries = Object.entries(object(body.variant, 'variant'));
    if (entries.length > 32) throw new ApiError('invalid-argument', 'too many variant axes');
    variant = Object.fromEntries(
      entries.map(([axis, value]) => [
        text(axis, 'variant axis', 256),
        text(value, 'variant value', 256),
      ]),
    );
  }
  const fixture =
    body.fixture === undefined ? undefined : oneOf(body.fixture, 'fixture', ['typical', 'long']);
  if (
    fixture &&
    (page !== null || body.layout || body.entity === undefined || body.record === undefined)
  ) {
    throw new ApiError('invalid-argument', 'fixture requires an entity sheet record');
  }
  return {
    id,
    page,
    state,
    ...(body.layout === true && { layout: true as const }),
    node: text(body.node, 'node', 1024),
    type: text(body.type, 'type', 256),
    ...(body.component !== undefined && { component: text(body.component, 'component', 256) }),
    ...(variant !== undefined && { variant }),
    ...(body.entity !== undefined && { entity: text(body.entity, 'entity', 256) }),
    ...(body.record !== undefined && { record: text(body.record, 'record', 256) }),
    ...(fixture && { fixture }),
    width: integer(body.width, 'width', 1, 100_000),
    theme: oneOf(body.theme, 'theme', ['light', 'dark']),
    revision: { head: gitId(revision.head, 'revision.head'), dirty: revision.dirty },
    comment: text(body.comment, 'comment'),
  };
}

type StoredAnnotation = Annotation & { at?: string };

export class Annotations {
  readonly pins: StoredAnnotation[];
  private readonly file: string;

  constructor(dir: string) {
    this.file = join(dir, 'annotations.jsonl');
    this.pins = readLines<StoredAnnotation>(this.file);
  }

  add(body: Record<string, unknown>): Annotation {
    const pin = {
      ...annotation(body, (this.pins.at(-1)?.id ?? 0) + 1),
      at: new Date().toISOString(),
    };
    try {
      appendLine(this.file, `${JSON.stringify(pin)}\n`);
    } catch (error) {
      throw new ApiError('log', `cannot save annotation: ${String(error)}`, 500);
    }
    this.pins.push(pin);
    return pin;
  }
}
