import { type CNode, composeState } from '../compose.js';
import { type Model, stageAtLeast } from '../model.js';
import { nodeName, nodePathInView } from '../names.js';
import { SIZE_CLASSES } from '../schema/common.js';
import { isAction } from '../schema/node.js';

export interface FlowEdge {
  from: string;
  to: string | null;
  via: string;
  kind: string;
}

export interface Flows {
  states: string[];
  edges: FlowEdge[];
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The navigation graph of a feature (HOF §5), built per state over the three size classes. */
export function buildFlows(model: Model, feature: string): Flows {
  const pages = model.pages.filter((p) => p.feature === feature);
  const featurePages = new Set(pages.map((p) => p.id));
  const stateIds = new Set<string>();
  const edges = new Map<string, FlowEdge>();
  const withLayout = stageAtLeast(model.studio?.stage ?? 'pages', 'layout');

  /** A target outside the feature is written `<page>#<STATE>`. */
  const target = (state: string): string => {
    const known = model.states.get(state);
    return known && !featurePages.has(known.page) ? `${known.page}#${state}` : state;
  };

  for (const entry of pages) {
    entry.page.states.forEach((state, index) => {
      stateIds.add(state.id);
      const add = (to: string | null, via: string, kind: string) => {
        const edge = { from: state.id, to, via, kind };
        edges.set(JSON.stringify([edge.from, edge.via, edge.kind, edge.to]), edge);
      };
      for (const sizeClass of SIZE_CLASSES) {
        const composed = composeState(model, entry, index, sizeClass, withLayout, {
          perRecord: true,
        });
        const visit = (
          node: CNode,
          owner: CNode | undefined,
          record: { id: string; groupHeader: boolean } | undefined,
          groupHeader = false,
        ) => {
          let name: string;
          let nextOwner = owner;
          let nextRecord = record;
          if (node.type === '@record') {
            nextRecord = node.record ? { id: String(node.record.data.id), groupHeader } : undefined;
            name = '';
          } else if (node.type === '@group' || node.type === '@disclosure') {
            name = '';
          } else if (owner !== undefined && record !== undefined) {
            // Written control paths end in an index, so this suffix identifies the group header.
            const suffix = record.groupHeader ? '.@header' : '';
            name = `${nodeName(owner.origin)}#${record.id}.${nodePathInView(node.origin.pointer)}${suffix}`;
          } else name = nodeName(node.origin);
          if (node.type === 'Entity' || node.type === 'Collection') nextOwner = node;
          for (const value of Object.values(node.props)) {
            if (!isAction(value) || name === '') continue;
            add(value.to === undefined ? null : target(value.to), name, value.kind);
            if (value.confirm !== undefined) add(target(value.confirm), name, 'confirm');
          }
          for (const [slot, list] of Object.entries(node.slots)) {
            for (const child of list) {
              visit(child, nextOwner, nextRecord, node.type === '@group' && slot === 'header');
            }
          }
          for (const child of node.children) visit(child, nextOwner, nextRecord);
        };
        for (const root of composed.base) visit(root, undefined, undefined);
        for (const overlay of composed.overlays) visit(overlay.root, undefined, undefined);
      }
      if (withLayout) {
        (model.layout?.navigation ?? []).forEach((item, i) => {
          add(target(item.to), `layout.navigation.${i}`, 'navigate');
        });
      }
    });
  }
  return {
    states: [...stateIds].sort(compare),
    edges: [...edges.values()].sort(
      (a, b) =>
        compare(a.from, b.from) ||
        compare(a.via, b.via) ||
        compare(a.kind, b.kind) ||
        compare(a.to ?? '', b.to ?? ''),
    ),
  };
}
