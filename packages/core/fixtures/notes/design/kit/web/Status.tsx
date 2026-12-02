import type { KitProps } from './types';

export default function Status({ variant, props }: KitProps) {
  return (
    <span className={`status status--${variant.kind ?? 'info'}`}>
      <span className="status__icon" data-icon={String(props.icon)} aria-hidden="true" />
      {String(props.label)}
    </span>
  );
}
