import type { KitProps } from './types';

export default function Banner({ variant, props, slots }: KitProps) {
  return (
    <div className={`banner banner--${variant.kind ?? 'info'}`} role="status">
      <span className="banner__icon" data-icon={String(props.icon)} aria-hidden="true" />
      <span className="banner__label">{String(props.label)}</span>
      {slots.actions}
    </div>
  );
}
