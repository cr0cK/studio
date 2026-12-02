import type { KitProps } from './types';

export default function ListItem({ state, props, slots }: KitProps) {
  return (
    <div className="list-item" data-state={state}>
      {props.icon ? (
        <span className="list-item__icon" data-icon={String(props.icon)} aria-hidden="true" />
      ) : null}
      <span className="list-item__text">
        <span className="list-item__title" title={String(props.title)}>
          {String(props.title)}
        </span>
        {props.subtitle ? (
          <span className="list-item__subtitle" title={String(props.subtitle)}>
            {String(props.subtitle)}
          </span>
        ) : null}
      </span>
      {slots.trailing}
    </div>
  );
}
