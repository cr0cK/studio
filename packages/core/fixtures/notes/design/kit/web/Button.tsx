import type { ReactNode } from 'react';

interface Props {
  variant: Record<string, string>;
  state: string;
  props: Record<string, unknown>;
  slots: Record<string, ReactNode>;
}

export default function Button({ variant, props }: Props) {
  return (
    <button type="button" className={`button button--${variant.kind ?? 'primary'}`}>
      {String(props.label)}
    </button>
  );
}
