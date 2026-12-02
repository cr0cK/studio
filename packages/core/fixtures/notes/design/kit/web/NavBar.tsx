import type { KitProps } from './types';

export default function NavBar({ props, slots }: KitProps) {
  return (
    <nav className="nav-bar" aria-label={String(props.label)}>
      {slots.items}
    </nav>
  );
}
