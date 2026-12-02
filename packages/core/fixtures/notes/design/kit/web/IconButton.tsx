import type { KitProps } from './types';

export default function IconButton({ state, props }: KitProps) {
  return (
    <button
      type="button"
      className="icon-button"
      aria-label={String(props.label)}
      data-state={state}
      disabled={state === 'disabled'}
    >
      <span className="icon-button__icon" data-icon={String(props.icon)} aria-hidden="true" />
    </button>
  );
}
