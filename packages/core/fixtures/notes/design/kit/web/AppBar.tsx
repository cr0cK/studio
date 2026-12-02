import type { KitProps } from './types';

export default function AppBar({ props, slots }: KitProps) {
  return (
    <header className="app-bar">
      {slots.leading}
      <span className="app-bar__title">{String(props.title)}</span>
      {slots.actions}
    </header>
  );
}
