import type { ReactNode } from 'react';
import { fieldLabel } from './field-label';

export default function TextField({ props, slots }: { props: Record<string, unknown>; slots: Record<string, ReactNode> }) {
  return (
    <label className="text-field">
      {fieldLabel(props.label)}
      <input className="text-field__input" placeholder={String(props.placeholder ?? '')} />
      {slots.error}
    </label>
  );
}
