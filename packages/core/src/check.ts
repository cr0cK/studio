import { designMdFindings, patternFindings } from './checks/docs.js';
import { fixtureFindings } from './checks/fixtures.js';
import { iconAssets } from './checks/icons.js';
import { cssFindings, kitScriptFindings } from './checks/kit-source.js';
import { composedFindings, entityText, sampleFindings, statesRequired } from './checks/pages.js';
import { headerRefs, layoutRefs, pageDeepFindings, systemRefs } from './checks/refs.js';
import { fontAssets, spaceGrid, tokenContrast, typeRoles } from './checks/tokens.js';
import { dedupeFindings, type Finding, finding } from './finding.js';
import { isKitScript } from './kit-import.js';
import {
  type Fatal,
  FILES,
  type Group,
  loadModel,
  type Model,
  type PageEntry,
  stageAtLeast,
} from './model.js';
import type { Stage } from './schema/files.js';

export interface CheckOptions {
  /** Only these pages (and the shared files). */
  pages?: string[] | undefined;
  /** Base64 files by path under design/fonts/, for handoff validation at stage pages. */
  fonts?: Record<string, string>;
}

export interface CheckResult {
  findings: Finding[];
  fatal?: Fatal | { code: 'unknown-page'; message: string };
  model?: Model;
}

const KIT_TSX_IDS = ['kit-import', 'kit-suspense', 'kit-inline-style'];
const KIT_CSS_IDS = ['kit-literal', 'kit-position', 'kit-tokens', 'status-role-scope'];
const TREE_IDS = [
  'primary-action',
  'overlay-single',
  'overlay-dismiss',
  'destructive-confirmed',
  'long-form-in-modal',
];

/** Runs the model checks of FND §4.1 over a map of paths to contents (no rendering). */
export function checkModel(files: Record<string, string>, options: CheckOptions = {}): CheckResult {
  const { model, findings: loaded, fatal } = loadModel(files);
  if (fatal) return { findings: [], fatal };
  const stage = model.studio?.stage ?? 'pages';
  const out: Finding[] = [...loaded];

  const failedPageIds = model.failed.pages.map((f) => /([^/]+)\.json$/.exec(f)?.[1] ?? f);
  if (options.pages) {
    const known = new Set([...model.pages.map((p) => p.id), ...failedPageIds]);
    const unknown = options.pages.filter((p) => !known.has(p));
    if (unknown.length > 0) {
      return {
        findings: [],
        fatal: { code: 'unknown-page', message: `no such page: ${unknown.join(', ')}` },
      };
    }
  }

  /** Runs a check unless a file it needs failed; says so with one warning per skipped check. */
  const run = (ids: string[], needs: Group[], fn: () => Finding[]) => {
    const failed = needs.flatMap((g) => model.failed[g]);
    if (failed.length > 0) {
      for (const id of ids) {
        out.push({
          ...finding(id, failed[0] as string, `skipped: ${failed.join(', ')} failed its schema`),
          severity: 'warning',
        });
      }
      return;
    }
    out.push(...fn());
  };

  // Every check that needs the pages and what they read.
  const PAGE_NEEDS: Group[] = [
    'studio',
    'entities',
    'data',
    'kit',
    'archetypes',
    'layers',
    'layout',
    'tokens',
    'icons',
  ];

  // design-md and patterns.
  const designMd = files[FILES.designMd];
  if (designMd === undefined) {
    out.push(finding('design-md', FILES.designMd, 'design/DESIGN.md is missing', { line: 1 }));
  } else out.push(...designMdFindings(FILES.designMd, designMd));
  for (const file of Object.keys(files).sort()) {
    if (/^design\/patterns\/[^/]+\.md$/.test(file))
      out.push(...patternFindings(model, file, files[file] as string));
  }

  run(['fixture'], ['entities', 'data'], () => fixtureFindings(model));
  run(['token-contrast', 'space-grid', 'type-roles'], ['tokens'], () => [
    ...tokenContrast(model),
    ...spaceGrid(model),
    ...typeRoles(model),
  ]);
  run(['asset'], ['tokens'], () =>
    fontAssets(model, model.studio?.stage === 'pages' ? options.fonts : undefined),
  );
  run(['asset'], ['icons'], () => iconAssets(model));

  // References between pages, entities and navigation hold at every stage.
  run(['unknown-ref'], ['entities', 'archetypes', 'icons', 'tokens', 'layout'], () =>
    headerRefs(model),
  );

  // The layout joins a page's composed tree from stage layout only.
  const pageNeeds = PAGE_NEEDS.filter((g) => g !== 'layout' || stageAtLeast(stage, 'layout'));
  const pages = selectPages(model, stage, options.pages);

  if (stageAtLeast(stage, 'direction')) {
    run(['sample'], ['pages'], () => sampleFindings(model));
    run(['unknown-ref'], ['kit', 'layers', 'tokens'], () => systemRefs(model));
  }

  if (stageAtLeast(stage, 'kit')) {
    const scripts: string[] = [];
    const css: string[] = [];
    for (const file of Object.keys(files).sort()) {
      if (isKitScript(file)) scripts.push(file);
      else if (/^design\/kit\/web\/.+\.css$/.test(file)) css.push(file);
    }
    run(KIT_TSX_IDS, [], () =>
      scripts.flatMap((f) => kitScriptFindings(model, f, files[f] as string)),
    );
    run(KIT_CSS_IDS, ['kit', 'tokens'], () =>
      css.flatMap((f) =>
        cssFindings(model, f, files[f] as string, /\/([A-Z][A-Za-z0-9]*)\.css$/.exec(f)?.[1]),
      ),
    );
    run(['status-cue'], ['kit'], () => statusCue(model));
    run(['schema'], ['kit'], () => kitImplementations(model, scripts, css));
  }

  if (stageAtLeast(stage, 'layout')) {
    run(['unknown-ref'], PAGE_NEEDS, () => layoutRefs(model));
    run(TREE_IDS, PAGE_NEEDS, () => composedFindings(model, undefined));
  }

  if (stageAtLeast(stage, 'direction')) {
    // A page that failed its schema is not read: the checks that read it, and the state ids it
    // would hold, say so once.
    if (model.failed.pages.length > 0) {
      for (const id of ['states-required', 'entity-text', 'unknown-ref']) {
        out.push({
          ...finding(
            id,
            model.failed.pages[0] as string,
            `skipped: ${model.failed.pages.join(', ')} failed its schema`,
          ),
          severity: 'warning',
        });
      }
    }
    for (const entry of pages) {
      run(['unknown-ref'], pageNeeds, () => pageDeepFindings(model, entry));
      run(['states-required'], ['entities'], () =>
        stageAtLeast(stage, 'direction') ? statesRequired(entry) : [],
      );
      run(['entity-text'], ['entities', 'data'], () => entityText(model, entry));
      run(TREE_IDS, pageNeeds, () => composedFindings(model, entry, stageAtLeast(stage, 'layout')));
    }
  }

  let result = dedupeFindings(out);
  if (options.pages) {
    const keep = new Set(options.pages);
    result = result.filter((f) => {
      if (f.severity === 'warning') return true;
      const m = /^design\/pages\/[^/]+\/([^/]+)\.json$/.exec(f.file);
      return !m || keep.has(m[1] as string);
    });
  }
  return { findings: result, model };
}

/** The pages the page-level checks read at a stage (FND §4.4), narrowed by the owner's choice. */
function selectPages(model: Model, stage: Stage, only?: string[]): PageEntry[] {
  let pages: PageEntry[] = [];
  if (stage === 'pages') pages = model.pages;
  else if (stageAtLeast(stage, 'direction'))
    pages = model.pages.filter((p) => p.page.sample === true);
  return only ? pages.filter((p) => only.includes(p.id)) : pages;
}

const STATUS = ['Status', 'Banner', 'Toast'];

/** `status-cue` (FND §2.5): a status always carries a label and an icon. */
function statusCue(model: Model): Finding[] {
  const out: Finding[] = [];
  for (const name of STATUS) {
    const entry = model.kit[name];
    if (!entry) continue;
    const { props } = entry.kit;
    if (props.label?.type !== 'string' || !props.label.required) {
      out.push(
        finding('status-cue', entry.file, `${name} has a required string prop "label"`, {
          pointer: props.label ? '/props/label' : '/props',
        }),
      );
    }
    if (props.icon?.type !== 'icon' || !props.icon.required) {
      out.push(
        finding('status-cue', entry.file, `${name} has a required icon prop "icon"`, {
          pointer: props.icon ? '/props/icon' : '/props',
        }),
      );
    }
  }
  return out;
}

/** Each contract has its implementation and stylesheet, each implementation its contract. */
function kitImplementations(model: Model, scripts: string[], css: string[]): Finding[] {
  const out: Finding[] = [];
  for (const [name, { file }] of Object.entries(model.kit)) {
    for (const ext of ['tsx', 'css']) {
      if (!(`design/kit/web/${name}.${ext}` in model.files)) {
        out.push(
          finding('schema', file, `design/kit/web/${name}.${ext} is missing`, { pointer: '' }),
        );
      }
    }
  }
  for (const file of [...scripts, ...css]) {
    const m = /^design\/kit\/web\/([A-Z][A-Za-z0-9]*)\.(tsx|css)$/.exec(file);
    if (m && !((m[1] as string) in model.kit)) {
      out.push(finding('unknown-ref', file, `${m[1]} has no contract in design/kit/`, { line: 1 }));
    }
  }
  return out;
}

export function hasErrors(findings: readonly Finding[]): boolean {
  return findings.some((f) => f.severity === 'error');
}
