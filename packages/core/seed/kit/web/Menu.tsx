import type { KitProps } from './types';

export default function Menu({ slots }: KitProps) {
  return <div className="menu">{slots.items}</div>;
}
