import { renderToString } from 'react-dom/server';
import { expect, test } from 'vitest';
import { App, TABS } from './App';

test('renders the three tabs', () => {
  const html = renderToString(<App />);
  for (const tab of TABS) expect(html).toContain(tab);
});
