import { type Finding, finding, pointerOf } from '../finding.js';
import type { Model } from '../model.js';

/** `asset` for the icon set (FND §2.1): one SVG per icon, 24 × 24, drawn with `currentColor`. */
export function iconAssets(model: Model): Finding[] {
  const out: Finding[] = [];
  const icons = model.icons ?? {};
  for (const name of Object.keys(icons)) {
    if (!model.iconFiles.includes(name)) {
      out.push(
        finding('asset', 'design/icons/index.json', `design/icons/${name}.svg is missing`, {
          pointer: pointerOf([name]),
        }),
      );
    }
  }
  for (const name of model.iconFiles) {
    const file = `design/icons/${name}.svg`;
    if (!(name in icons))
      out.push(finding('asset', file, `${name} is not listed in icons/index.json`, { line: 1 }));
    const text = model.files[file] ?? '';
    const line = (index: number) => text.slice(0, index).split('\n').length;
    const viewBox = /viewBox\s*=\s*(["'])([\s\S]*?)\1/.exec(text);
    if (viewBox?.[2]?.trim().replace(/\s+/g, ' ') !== '0 0 24 24') {
      out.push(
        finding('asset', file, 'an icon has viewBox "0 0 24 24"', {
          line: line(viewBox?.index ?? 0),
        }),
      );
    }
    for (const m of text.matchAll(/\b(fill|stroke)\s*=\s*(["'])([\s\S]*?)\2/g)) {
      if (!['none', 'currentColor'].includes((m[3] as string).trim())) {
        out.push(
          finding('asset', file, `${m[1]}="${m[3]}": an icon is drawn with currentColor`, {
            line: line(m.index ?? 0),
          }),
        );
      }
    }
  }
  return out;
}
