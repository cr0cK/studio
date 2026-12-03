import { expect, test } from 'vitest';
import { nodeName } from './names.js';

test.each([
  ['design/pages/notes/notes-list.json', '/tree/list/0', 'list.0'],
  ['design/layout/app.json', '/zones/main/0', 'layout.main.0'],
  ['design/entities.json', '/note/views/row/0', 'entity.note.row.0'],
  ['design/pages/notes/notes-list.json', '/states/0/overlay', 'overlay'],
  ['design/pages/notes/notes-list.json', '/states/0/overlay/0', 'overlay.0'],
])('node names in %s at %s retain slots called children and slots', (file, root, name) => {
  const pointer = `${root}/slots/children/0/children/0/slots/slots/0`;
  expect(nodeName({ file, pointer })).toBe(`${name}.children.0.0.slots.0`);
});
