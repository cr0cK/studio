import {
  type CNode,
  type ComposedState,
  composeState,
  type PageEntry,
  type SizeClass,
  walkComposed,
} from '@studio/core';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fontFaceCss, referenceCss, referenceFontCss, shellCss, tokenCss } from './css.js';
import { aloneProps, type Ctx, describeThrown, drawNode, KitNodeForCheck } from './draw.js';
import { nodeName } from './names.js';
import type { RenderFailure, RenderInput, RenderOutput } from './types.js';

export function sizeClassOf(width: number): SizeClass {
  return width < 600 ? 'compact' : width < 840 ? 'medium' : 'expanded';
}

const escapeHtml = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

const ZONE_TAG: Record<string, string> = { header: 'header', footer: 'footer', aside: 'aside' };

/** Replaces each empty `data-icon` span with the SVG of `design/icons/<name>.svg` (FND-P2-O1). */
function fillIcons(html: string, files: Record<string, string>): string {
  return html.replace(
    /<span\b([^>]*?\bdata-icon="([^"]*)"[^>]*)><\/span>/g,
    (whole, attrs: string, name: string) => {
      const svg = files[`design/icons/${name}.svg`];
      if (!svg) return whole;
      const inner = svg
        .replace(/<\?xml[^>]*\?>/g, '')
        .trim()
        .replace(/^<svg\b/, '<svg aria-hidden="true" focusable="false"');
      return `<span ${attrs.trim()}>${inner}</span>`;
    },
  );
}

/** A kit node of a composed state, with the record whose view it is in. */
interface KitInstance {
  node: CNode;
  record: Ctx['record'];
}

function kitNodes(model: RenderInput['model'], composed: ComposedState): KitInstance[] {
  const out: KitInstance[] = [];
  const visit = (c: CNode, ancestors: readonly CNode[]) => {
    if (!model.kit[c.type]) return;
    const holder = [...ancestors].reverse().find((a) => a.type === '@record');
    out.push({
      node: c,
      record: holder?.record
        ? {
            entity: holder.record.entity,
            id: String(holder.record.data.id),
            data: holder.record.data,
          }
        : undefined,
    });
  };
  walkComposed(composed.base, visit);
  for (const o of composed.overlays) walkComposed([o.root], visit);
  return out;
}

/** Draws one state of a page at a viewport and theme as a static HTML document (FND §3). */
export function renderDocument(input: RenderInput): RenderOutput {
  const { model, page: entry, viewport, theme } = input;
  const sizeClass = sizeClassOf(viewport.width);
  const composed = composeState(model, entry, input.stateIndex, sizeClass, input.withLayout, {
    perRecord: true,
  });
  const state = entry.page.states[input.stateIndex];
  const stateId = state?.id ?? '';
  const screenClass =
    input.reference !== undefined ? 'studio-screen studio-screen--reference' : 'studio-screen';
  const failures: RenderFailure[] = [];
  const origins = new Map<string, { file: string; pointer: string }>();
  const ctx: Ctx = {
    model,
    page: entry,
    stateId,
    sizeClass,
    kit: input.kit,
    broken: new Map(),
    origins,
    href: input.href ?? (() => undefined),
    depth: 2,
  };

  // Each kit instance used by the state is rendered alone first, with its resolved props: only an
  // instance that fails is replaced by an error box, not its healthy siblings of the same type.
  const instances = kitNodes(model, composed);
  const reported = new Set<string>();
  const report = (component: string, message: string) => {
    if (reported.has(`${component}\0${message}`)) return;
    reported.add(`${component}\0${message}`);
    failures.push({ component, message });
  };
  // Children before parents: a parent is pre-checked with its failed children as error boxes.
  for (const { node: c, record } of [...instances].reverse()) {
    const impl = input.kit[c.type];
    if (!impl) {
      report(c.type, 'no implementation was built');
      continue;
    }
    if ('error' in impl) {
      report(c.type, impl.error);
      continue;
    }
    const at = { ...ctx, record };
    try {
      renderToStaticMarkup(
        createElement(KitNodeForCheck, {
          impl,
          props: aloneProps(c, at),
          attrs: {},
          action: undefined,
        }),
      );
    } catch (error) {
      const message = `threw while rendering: ${describeThrown(error)}`;
      ctx.broken.set(c, message);
      report(c.type, message);
    }
  }

  const body = (): ReactNode => {
    const layers = composed.overlays.map((overlay, i) => {
      const layer = overlay.layer ?? 'modal';
      const def = model.layers?.layers.find((l) => l.name === layer);
      const content = drawNode(overlay.root, { ...ctx, depth: 3 });
      const attrs: Record<string, unknown> = {};
      let inner: ReactNode = content;
      if (layer === 'modal') {
        const html = renderToStaticMarkup(content as never);
        if (!/role="dialog"/.test(html)) {
          attrs.role = 'dialog';
          attrs['aria-modal'] = 'true';
          attrs['aria-label'] = state?.label ?? stateId;
        } else {
          // The kit's own dialog is a modal too: complete its semantics.
          const fixed = html.replace(/<[^>]*\brole="dialog"[^>]*>/, (tag) =>
            /\baria-modal=/.test(tag)
              ? tag
              : tag.replace('role="dialog"', 'role="dialog" aria-modal="true"'),
          );
          attrs.dangerouslySetInnerHTML = { __html: fixed };
          inner = undefined;
        }
      }
      return createElement(
        'div',
        { key: i, className: 'studio-layer', 'data-studio-layer': layer },
        def?.scrim
          ? createElement('div', {
              className: 'studio-scrim studio-layer__scrim',
              'aria-hidden': 'true',
            })
          : null,
        createElement('div', { className: 'studio-layer__body', ...attrs }, inner),
      );
    });
    const contents = (n: CNode, i: number) =>
      createElement('div', { key: i, style: { display: 'contents' } }, drawNode(n, ctx));
    const zones = composed.zones;
    const shell: ReactNode =
      zones.length > 0
        ? createElement(
            'div',
            { className: 'studio-shell', 'data-studio-nav': model.layout?.adapt[sizeClass] },
            zones.map((zone) =>
              createElement(
                zone.hasSlot ? 'main' : (ZONE_TAG[zone.name] ?? 'div'),
                {
                  key: zone.name,
                  className: `studio-zone${zone.hasSlot ? ' studio-zone--main' : ''}`,
                  'data-studio-zone': zone.name,
                },
                zone.nodes.map(contents),
              ),
            ),
          )
        : createElement(
            'main',
            { className: 'studio-zone studio-zone--main' },
            composed.base.map(contents),
          );
    return createElement(
      'div',
      {
        className: screenClass,
        'data-studio-page': entry.id,
        'data-studio-state': stateId,
        style: { minHeight: `${viewport.height}px` },
      },
      shell,
      layers,
    );
  };

  let markup: string;
  try {
    markup = renderToStaticMarkup(body() as never);
  } catch (error) {
    // The page cannot be drawn whole: draw each instance alone, each in its own guard.
    failures.push({ message: `the page failed to render: ${describeThrown(error)}` });
    const pieces = instances.map(({ node: c, record }, i) => {
      try {
        const impl = input.kit[c.type];
        if (!impl || 'error' in impl) throw new Error('not built');
        return renderToStaticMarkup(
          createElement(KitNodeForCheck, {
            impl,
            props: aloneProps(c, { ...ctx, record }),
            attrs: {
              'data-studio-node': nodeName(c.origin, c.id),
              'data-studio-component': c.type,
            },
            action: undefined,
          }),
        );
      } catch {
        return `<div class="studio-error-box" data-studio-index="${i}">${escapeHtml(c.type)}: failed</div>`;
      }
    });
    markup = `<div class="${screenClass}" style="min-height:${viewport.height}px"><main>${pieces.join('')}</main></div>`;
  }

  const used = new Set<string>();
  for (const { node } of instances) used.add(node.type);
  const kitCss = [...used]
    .sort()
    .map((name) => input.model.files[`design/kit/web/${name}.css`] ?? '')
    .join('\n');
  // The actual component can have fixed or absolute positioning, even when it is composed
  // inline. Keep each overlay example in the flow, including a layer reached by adaptation.
  const inlineLayers = entry.id.startsWith('@kit:')
    ? [...used]
        .filter((name) => model.kit[name]?.kit.layer)
        .map(
          (name) =>
            `.studio-section [data-studio-component="${name}"] { position: relative !important; inset: auto !important; transform: none !important; }`,
        )
    : [];
  const fonts = input.fonts ?? {};
  const css = [
    tokenCss(model, theme),
    `:root { --studio-min-target-px: ${model.studio?.minTarget ?? 44}px; }`,
    input.reference
      ? referenceFontCss(input.reference.fonts, fonts)
      : fontFaceCss(model, fonts, input.fontUrls),
    shellCss(model, sizeClass),
    kitCss,
    ...inlineLayers,
    ...(input.outlineNodes ?? []).map((node) => {
      const selector = node.replace(
        /[^\w./:@+-]/gu,
        (char) => `\\${char.codePointAt(0)?.toString(16)} `,
      );
      return `[data-studio-node="${selector}"] { outline: 2px solid #e11d48 !important; outline-offset: -2px !important; }`;
    }),
    ...(input.reference !== undefined ? [referenceCss(viewport.height)] : []),
  ]
    .join('\n')
    .replaceAll('</style', '<\\/style');

  let screen = fillIcons(markup, model.files);
  const framed = input.frame === true && sizeClass === 'compact';
  if (framed) {
    screen = `<div class="studio-device-page"><div class="studio-device" style="width:${viewport.width}px">${screen}</div></div>`;
  }
  const html = `<!doctype html>\n<html lang="${escapeHtml(model.studio?.locale ?? 'en')}" data-studio-theme="${theme}">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${escapeHtml(stateId)}</title>\n<style>\n${css}\n</style>\n</head>\n<body>\n${screen}\n</body>\n</html>\n`;
  return { html, failures, origins: Object.fromEntries(origins) };
}

export type { PageEntry };
