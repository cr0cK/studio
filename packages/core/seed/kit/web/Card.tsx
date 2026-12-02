import type { KitProps } from './types';

export default function Card({ variant, state, props, slots }: KitProps) {
  return (
    <div className={`card card--${variant.kind ?? 'flat'}`} data-state={state}>
      {props.title ? <p className="card__title">{String(props.title)}</p> : null}
      {slots.content}
    </div>
  );
}
