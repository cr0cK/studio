import type { ReactNode } from 'react';

export default function Menu({ slots }: { slots: Record<string, ReactNode> }) {
  return <div className="menu">{slots.items}</div>;
}
