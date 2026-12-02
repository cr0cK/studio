import type { ReactNode } from 'react';

export default function AppBar({ props, slots }: { props: Record<string, unknown>; slots: Record<string, ReactNode> }) {
  return (
    <header className="app-bar">
      <span className="app-bar__title">{String(props.title)}</span>
      {slots.actions}
    </header>
  );
}
