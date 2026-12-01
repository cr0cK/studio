import { useState } from 'react';

export const TABS = ['Layout', 'Kit', 'Pages'] as const;
export type Tab = (typeof TABS)[number];

export function App() {
  const [tab, setTab] = useState<Tab>('Layout');
  return (
    <main>
      <h1>studio</h1>
      <nav>
        {TABS.map((t) => (
          <button key={t} type="button" aria-pressed={t === tab} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </nav>
      <section>{tab} (placeholder)</section>
    </main>
  );
}
