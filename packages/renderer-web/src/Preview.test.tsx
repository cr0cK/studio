import { renderToString } from 'react-dom/server';
import { expect, test } from 'vitest';
import { Preview } from './Preview';

test('renders a token', () => {
  const html = renderToString(<Preview name="brand" token={{ $type: 'color', $value: '#fff' }} />);
  expect(html).toContain('brand');
});
