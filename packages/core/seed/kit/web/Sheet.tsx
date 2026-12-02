import type { KitProps } from './types';

export default function Sheet({ props, slots }: KitProps) {
  return (
    <section className="sheet" role="dialog" aria-modal="true" aria-label={String(props.title)}>
      <h2 className="sheet__title">{String(props.title)}</h2>
      <div className="sheet__body">{slots.body}</div>
      <div className="sheet__actions">{slots.actions}</div>
    </section>
  );
}
