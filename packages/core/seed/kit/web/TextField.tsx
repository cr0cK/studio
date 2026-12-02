import type { KitProps } from './types';

export default function TextField({ state, props, slots }: KitProps) {
  return (
    <label className="text-field" data-state={state}>
      <span className="text-field__label">{String(props.label)}</span>
      <input
        className="text-field__input"
        type={String(props.type ?? 'text')}
        defaultValue={props.value === undefined ? undefined : String(props.value)}
        placeholder={props.placeholder === undefined ? undefined : String(props.placeholder)}
        disabled={state === 'disabled'}
      />
      {props.helper ? <span className="text-field__helper">{String(props.helper)}</span> : null}
      {slots.error}
    </label>
  );
}
