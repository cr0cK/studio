import { expect, test } from 'vitest';
import { checkModel } from '../index.js';
import { notesModel } from '../test-support.js';
import { PATTERN_HEADINGS } from './docs.js';

const base = notesModel();
const file = 'design/patterns/x.md';

function checkPattern(frontMatter: string) {
  const body = PATTERN_HEADINGS.map((heading) => `## ${heading}\n`).join('\n');
  return checkModel({ ...base, [file]: `---\n${frontMatter}\n---\n\n${body}` }).findings;
}

test.each([
  ['double-quoted scalar', 'provenance: "seed', 2],
  ['single-quoted scalar', "provenance: 'seed", 2],
  ['flow list item', 'provenance:\n  source: extracted\n  from: [a:1, "b:2]', 4],
  ['flow map value', "\nprovenance: { source: 'seed }", 3],
  ['indented list item', "provenance:\n  source: extracted\n  from:\n    - 'a:1", 5],
])('pattern front matter reports an unterminated %s', (_kind, frontMatter, line) => {
  expect(checkPattern(frontMatter)).toEqual([
    {
      check: 'schema',
      severity: 'error',
      file,
      line,
      message: `unterminated quote in front matter on line ${line}`,
    },
  ]);
});

test('pattern front matter accepts closed quotes', () => {
  expect(
    checkPattern('component: "Button"\nprovenance: { source: \'extracted\', from: ["a,b:1"] }'),
  ).toEqual([]);
});
