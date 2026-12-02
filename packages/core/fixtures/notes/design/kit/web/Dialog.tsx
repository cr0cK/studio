import type { KitProps } from './types';

export default function Dialog({ props, slots }: KitProps) {
  return (
    <section className="dialog" role="dialog" aria-modal="true" aria-label={String(props.title)}>
      <h2 className="dialog__title">{String(props.title)}</h2>
      <div className="dialog__body">{slots.body}</div>
      <div className="dialog__actions">{slots.actions}</div>
    </section>
  );
}
