import type { KitProps } from './types';

export default function Switch({ state, props }: KitProps) {
  const on = props.value === true;
  return (
    <div className="switch" data-state={state} data-on={on ? 'true' : 'false'}>
      <span className="switch__label">{String(props.label)}</span>
      <span
        className="switch__track"
        role="switch"
        aria-checked={on}
        aria-label={String(props.label)}
        aria-disabled={state === 'disabled'}
        tabIndex={state === 'disabled' ? -1 : 0}
      >
        <span className="switch__thumb" />
      </span>
    </div>
  );
}
