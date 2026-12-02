import type { KitProps } from './types';

export default function Button({ variant, state, props }: KitProps) {
  return (
    <button
      type="button"
      className={`button button--${variant.kind ?? 'primary'}`}
      data-state={state}
      disabled={state === 'disabled'}
    >
      {props.icon ? (
        <span className="button__icon" data-icon={String(props.icon)} aria-hidden="true" />
      ) : null}
      {String(props.label)}
    </button>
  );
}
