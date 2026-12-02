import type { ReactNode } from 'react';

/** What the renderer passes to every kit component. */
export interface KitProps {
  variant: Record<string, string>;
  state: string;
  props: Record<string, unknown>;
  slots: Record<string, ReactNode>;
}
