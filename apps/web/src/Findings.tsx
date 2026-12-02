import { sizeClassOf } from './annotations';
import type { Finding, FindingsSnapshot, ModelSnapshot } from './api';

export interface Preview {
  href: string;
  title: string;
  width: number;
  height: number;
}

export function diagnostic(
  finding: Finding,
  viewports: ModelSnapshot['viewports'] = {},
): Preview | undefined {
  const { page, state, width, viewport, theme, fixture, nodes } = finding;
  if (!page || !state) return;
  const query = new URLSearchParams({ page, state });
  if (width !== undefined) query.set('width', String(width));
  if (viewport) query.set('viewport', viewport);
  if (theme) query.set('theme', theme);
  if (fixture) query.set('fixture', fixture);
  for (const node of nodes ?? []) query.append('node', node);
  const named = viewport && Object.hasOwn(viewports, viewport) ? viewports[viewport] : undefined;
  const actualWidth = named?.width ?? width ?? (viewport ? Number(viewport) || 1280 : 1280);
  const heights = { compact: 812, medium: 1024, expanded: 800 };
  return {
    href: `/draw/diagnostic?${query}`,
    title: `Diagnostic · ${page}#${state}`,
    width: actualWidth,
    height: named?.height ?? heights[sizeClassOf(actualWidth)],
  };
}

export function findingItem(finding: Finding, tree: ModelSnapshot['tree'] | undefined) {
  if (!tree) return;
  const { component, file, page, pointer } = finding;
  const kit = component ?? /^design\/kit\/(?:web\/)?([^/]+)\.[^/.]+$/.exec(file)?.[1];
  if (kit && tree.kit.some(({ name }) => name === kit)) return `kit:${kit}`;
  if (file === 'design/entities.json') {
    const entity = pointer?.split('/')[1]?.replaceAll('~1', '/').replaceAll('~0', '~');
    if (tree.entities.some(({ name }) => name === entity)) return `entity:${entity}`;
  }
  if ((page === '@layout' || file === 'design/layout/app.json') && tree.hasLayout) return 'layout';
  const pageId = page ?? /^design\/pages\/[^/]+\/([^/]+)\.json$/.exec(file)?.[1];
  const state = tree.features.flatMap(({ pages }) => pages).find(({ id }) => id === pageId)
    ?.states[0];
  if (state) return `state:${state.id}`;
}

export interface FindingControls {
  tree?: ModelSnapshot['tree'] | undefined;
  viewports?: ModelSnapshot['viewports'] | undefined;
  openPreview: (preview: Preview) => void;
  selectItem: (item: string) => void;
  activeHref?: string | undefined;
}

export function FindingList({ items, controls }: { items: Finding[]; controls: FindingControls }) {
  return (
    <ul className="finding-list">
      {[...new Map(items.map((item) => [JSON.stringify(item), item]))].map(([key, finding]) => {
        const { page, state, nodes, file, pointer, line, width, viewport, theme, fixture } =
          finding;
        const preview = diagnostic(finding, controls.viewports);
        const item = !preview && findingItem(finding, controls.tree);
        const location = [
          ...(preview
            ? [`${page}#${state}`, ...(nodes ?? [])]
            : [file, pointer, line && `line ${line}`]),
          viewport ?? width,
          theme && (theme === 'light' ? 'Light' : 'Dark'),
          fixture,
        ]
          .filter(Boolean)
          .join(' · ');
        const contents = (
          <>
            <span className="finding-heading">
              <span className={`status-chip ${finding.severity}`}>{finding.severity}</span>
              <code>{finding.check}</code>
            </span>
            <span>{finding.message}</span>
            <small>{location}</small>
          </>
        );
        return (
          <li key={key}>
            {preview ? (
              <a
                className="finding"
                href={preview.href}
                aria-current={preview.href === controls.activeHref ? 'true' : undefined}
                onClick={(event) => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  controls.openPreview(preview);
                }}
              >
                {contents}
              </a>
            ) : item ? (
              <button type="button" className="finding" onClick={() => controls.selectItem(item)}>
                {contents}
              </button>
            ) : (
              <div className="finding">{contents}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function FindingsPanel({
  result,
  controls,
}: {
  result: FindingsSnapshot | undefined;
  controls: FindingControls;
}) {
  return (
    <section className="panel-content" aria-label="Findings">
      {result?.outdated && (
        <p className="outdated">
          <strong className="status-chip warning">Outdated</strong> The model changed since this
          check.
        </p>
      )}
      {result?.snapshot && (
        <p className="panel-note">
          studio check --changed --quick · design/ at <code>{result.snapshot.slice(0, 7)}</code>
        </p>
      )}
      {result?.error && <p role="alert">{result.error}</p>}
      {result?.noChange && <p>No change to check</p>}
      {result && result.findings.length > 0 ? (
        <FindingList items={result.findings} controls={controls} />
      ) : (
        result &&
        !result.noChange &&
        !result.error && <p>{result.snapshot ? 'No findings' : 'Waiting for check…'}</p>
      )}
    </section>
  );
}
