import type { KitProps } from './types';

export default function Menu({ slots }: KitProps) {
  return (
    <div className="menu" role="menu">
      {slots.items}
    </div>
  );
}
