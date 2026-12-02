import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { closureOf, decisionsOf, hasErrors, loadModel, pageSchema } from '@studio/core';
import { readDesignFiles } from '@studio/server';
import type { z } from 'zod';
import { readIfPresent, readText, requireFeature } from './sdp-project.js';
import { decisionSchema, type decisionsInput } from './sdp-schemas.js';
import { isDirectory } from './studio-session.js';

export function featurePages(dir: string) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map(({ name }) => {
      const id = name.slice(0, -5);
      try {
        const page = pageSchema.safeParse(JSON.parse(readText(join(dir, name))));
        if (page.success) return { id, states: page.data.states.map((state) => state.id) };
      } catch {
        // A page whose contents cannot be read still belongs to the feature.
      }
      return { id, states: [] };
    });
}

function parseDecisions(text: string): z.infer<typeof decisionSchema>[] {
  const decisions: z.infer<typeof decisionSchema>[] = [];
  for (const { text: line, struck } of decisionsOf(text)) {
    const bullet = line.slice(2).trimEnd();
    if (struck && !bullet.endsWith('~~')) continue;
    const body = struck ? bullet.slice(2, -2) : bullet;
    const match = /^\*\*(D\d+)\*\* \((\d{4}-\d{2}-\d{2})\)( \(proposed\))? (.+)$/.exec(body);
    if (!match) continue;
    let rule = (match[4] ?? '').trim();
    const tags: string[] = [];
    let replaces: string | null = null;
    // FND allows both a replacement and tags at the end of the rule.
    for (;;) {
      const suffix =
        /(?:^|\s)(?:\[(?<tag>(?:page|state|component|entity|token):[^\]\s]+)\]|\(replaces (?<replaces>D\d+)\))$/.exec(
          rule,
        );
      if (!suffix) break;
      if (suffix.groups?.tag) tags.unshift(suffix.groups.tag);
      if (suffix.groups?.replaces) replaces = suffix.groups.replaces;
      rule = rule.slice(0, suffix.index).trimEnd();
    }
    const parsed = decisionSchema.safeParse({
      id: match[1],
      date: match[2],
      proposed: match[3] !== undefined,
      rule,
      tags,
      replaces,
      struck,
    });
    if (parsed.success) decisions.push(parsed.data);
  }
  return decisions;
}

function exportTags(root: string, feature: string): string[] | undefined {
  try {
    const loaded = loadModel(readDesignFiles(root));
    if (loaded.fatal || loaded.model.studio?.stage !== 'pages' || hasErrors(loaded.findings)) {
      return undefined;
    }
    const closure = closureOf(loaded.model, feature);
    return [
      ...closure.components.map((id) => `component:${id}`),
      ...closure.entities.map((id) => `entity:${id}`),
    ];
  } catch {
    // An unreadable file also prevents building the full closure.
    return undefined;
  }
}

export function readDecisions(
  root: string,
  { feature, all }: z.infer<typeof decisionsInput>,
  pages = feature === undefined ? undefined : featurePages(requireFeature(root, feature)),
) {
  const design = join(root, 'design');
  const text = isDirectory(design) ? readIfPresent(join(design, 'DESIGN.md')) : undefined;
  const decisions = parseDecisions(text ?? '').filter((d) => all || !d.struck);
  if (feature === undefined || pages === undefined) return { decisions, partial: false };

  const extra = exportTags(root, feature);
  const matching = new Set(extra);
  for (const { id, states } of pages) {
    matching.add(`page:${id}`);
    for (const state of states) matching.add(`state:${state}`);
  }
  return {
    decisions: decisions.filter(
      ({ tags }) =>
        tags.length === 0 || tags.some((tag) => tag.startsWith('token:') || matching.has(tag)),
    ),
    partial: extra === undefined,
  };
}
