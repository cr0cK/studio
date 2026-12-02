import type { KitProps } from './types';

export default function Toast({ variant, props, slots }: KitProps) {
  return (
    <div className={`toast toast--${variant.kind ?? 'info'}`} role="status">
      <span className="toast__icon" data-icon={String(props.icon)} aria-hidden="true" />
      <span className="toast__label">{String(props.label)}</span>
      {slots.action}
    </div>
  );
}
