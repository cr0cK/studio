import { layoutPage, loadModel, type Model, type PageEntry, withStressSet } from '@studio/core';
import {
  describeThrown,
  entityPage,
  entitySheetModel,
  type KitMap,
  kitSheetPage,
  renderDocument,
} from '@studio/renderer-web';
import { loadKit } from './bundle.js';
import { installDeterminism } from './determinism.js';
import type { WorkerRequest, WorkerResponse } from './protocol.js';

/**
 * The render worker (FND §3): a Node child process that bundles the kit's code, runs it, and draws
 * the pages. It speaks to its parent over IPC and exits when the channel closes.
 */
let model: Model | undefined;
let kit: KitMap = {};
let fonts: Record<string, string> = {};
const stress = new Map<string, Model>();

const send = (message: WorkerResponse) => process.send?.(message);

async function handle(message: WorkerRequest): Promise<void> {
  if (message.type === 'init') {
    if (message.deterministic) installDeterminism();
    const loaded = loadModel(message.files);
    model = loaded.model;
    fonts = message.fonts;
    stress.clear();
    kit = await loadKit(message.files, Object.keys(loaded.model.kit), message.kitDir);
    send({
      type: 'ready',
      buildErrors: Object.fromEntries(
        Object.entries(kit).flatMap(([n, k]) => ('error' in k ? [[n, k.error]] : [])),
      ),
    });
    return;
  }
  if (!model) throw new Error('the worker is not initialised');
  if (message.type === 'reload') {
    model = loadModel(message.files).model;
    stress.clear();
    send({ type: 'reloaded', id: message.id });
    return;
  }
  let view = model;
  if (message.fixture) {
    let stressed = stress.get(message.fixture);
    if (!stressed) {
      stressed = withStressSet(model, message.fixture);
      stress.set(message.fixture, stressed);
    }
    view = stressed;
  }
  const { pageId } = message;
  let entry: PageEntry | undefined;
  if (pageId === '@layout') entry = layoutPage(view);
  else if (pageId.startsWith('@kit:')) entry = kitSheetPage(view, pageId.slice(5));
  else if (pageId.startsWith('@entity:')) {
    const name = pageId.slice(8);
    view = entitySheetModel(view, name);
    entry = entityPage(view, name);
  } else entry = view.pages.find((p) => p.id === pageId);
  if (!entry) throw new Error(`no such page: ${message.pageId}`);
  const hrefs = message.hrefs;
  const out = renderDocument({
    model: view,
    page: entry,
    stateIndex: message.stateIndex,
    viewport: message.viewport,
    theme: message.theme,
    kit,
    fonts,
    ...(message.fontUrls ? { fontUrls: message.fontUrls } : {}),
    ...(message.outlineNodes ? { outlineNodes: message.outlineNodes } : {}),
    withLayout: message.withLayout,
    ...(message.frame ? { frame: true } : {}),
    ...(message.reference ? { reference: message.reference } : {}),
    href: (stateId) => (Object.hasOwn(hrefs, stateId) ? hrefs[stateId] : undefined),
  });
  send({ type: 'rendered', id: message.id, ...out });
}

process.on('message', (message: WorkerRequest) => {
  handle(message).catch((error: unknown) =>
    send(
      message.type === 'init'
        ? { type: 'init-error', message: describeThrown(error) }
        : { type: 'error', id: message.id, message: describeThrown(error) },
    ),
  );
});
// The parent going away ends the worker.
process.on('disconnect', () => process.exit(0));
