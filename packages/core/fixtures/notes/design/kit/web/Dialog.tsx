import type { ReactNode } from 'react';

export default function Dialog({ props, slots }: { props: Record<string, unknown>; slots: Record<string, ReactNode> }) {
  return (
    <section className="dialog" aria-label={String(props.title)}>
      {slots.body}
      {slots.actions}
    </section>
  );
}
