import { useEffect, useState } from 'react';
import { type Snapshot, watchStudio } from './api';
import { Chat } from './Chat';

export const TABS = ['Layout', 'Kit', 'Pages'] as const;
export type Tab = (typeof TABS)[number];

/** The banners of LIV §1, §3.8 and §4, from what the server and the stream say. */
export function banners(snapshot: Snapshot | undefined, connected: boolean): string[] {
  const out: string[] = [];
  if (!connected) out.push('Reconnecting…');
  if (!snapshot) return out;
  out.push(...snapshot.warnings);
  if (snapshot.agent.state === 'none') out.push('No art director session');
  if (snapshot.agent.state === 'ended') {
    out.push('The art director session ended. Run studio up again.');
  }
  if (snapshot.delivery === 'failing') {
    out.push('The art director does not receive events: restart with studio up --inbox');
  }
  return out;
}

export function App() {
  const [tab, setTab] = useState<Tab>('Layout');
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [connected, setConnected] = useState(true);
  useEffect(() => watchStudio({ onSnapshot: setSnapshot, onConnection: setConnected }), []);
  const state = snapshot?.agent.state;
  const chatOff = !connected || state === 'none' || state === 'ended' || state === undefined;
  return (
    <div className="studio">
      <header>
        <strong>{snapshot?.product ?? 'studio'}</strong>
        <span>{snapshot ? (snapshot.branch ?? 'detached HEAD') : ''}</span>
        <span className="connection">{connected ? 'Connected' : 'Reconnecting…'}</span>
      </header>
      {banners(snapshot, connected).map((text) => (
        <p key={text} role="status" className="banner">
          {text}
        </p>
      ))}
      <main>
        <nav>
          {TABS.map((t) => (
            <button key={t} type="button" aria-pressed={t === tab} onClick={() => setTab(t)}>
              {t}
            </button>
          ))}
          <p>{tab} (placeholder)</p>
        </nav>
        <Chat items={snapshot?.chat ?? []} disabled={chatOff} />
      </main>
    </div>
  );
}
