import type { KitProps } from './types';

export default function Chip({ state, props }: KitProps) {
  return (
    <button
      type="button"
      className="chip"
      data-state={state}
      aria-pressed={state === 'selected'}
      disabled={state === 'disabled'}
    >
      {props.icon ? (
        <span className="chip__icon" data-icon={String(props.icon)} aria-hidden="true" />
      ) : null}
      {String(props.label)}
    </button>
  );
}
