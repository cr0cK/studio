import type { FunctionComponent, ReactNode } from 'react';

/** What the renderer passes to a kit component (FND §2.5). */
export interface KitProps {
  variant: Record<string, string>;
  state: string;
  props: Record<string, unknown>;
  slots: Record<string, ReactNode>;
}

/** A kit component's implementation: loaded, or the reason it could not be. */
export type KitImpl = { component: FunctionComponent<KitProps> } | { error: string };
export type KitMap = Record<string, KitImpl>;

/** One failure the renderer replaced with a labeled error box (FND §3 "Failures"). */
export interface RenderFailure {
  /** The component, or undefined when the whole page failed to render. */
  component?: string | undefined;
  message: string;
}

export interface RenderInput {
  model: import('@studio/core').Model;
  /** The page to draw, or undefined for the layout alone (stage `layout`). */
  page: import('@studio/core').PageEntry;
  stateIndex: number;
  viewport: { id: string; width: number; height: number };
  theme: 'light' | 'dark';
  kit: KitMap;
  /** Font files as base64, by path under `design/fonts/`. */
  fonts?: Record<string, string>;
  /** Same-origin URLs for an iframe CSP that disallows data URLs for fonts. */
  fontUrls?: Record<string, string>;
  /** Nodes to outline in a diagnostic drawing. */
  outlineNodes?: string[];
  /** Whether the layout is drawn around the page (stage `layout` and after). */
  withLayout: boolean;
  /** The compact class in a device frame, for pictures for people. */
  frame?: boolean;
  /**
   * A reference of a handoff bundle (HOF §6): the screen is the viewport, clipped and still, so the
   * document is what the capture shows. Its font assignments follow HOF §2.
   */
  reference?: { fonts: readonly import('@studio/core').HandoffFont[] };
  /** The file a state's action links to, at this viewport and theme; undefined for an inert link. */
  href?: (stateId: string) => string | undefined;
}

export interface RenderOutput {
  html: string;
  failures: RenderFailure[];
  /** Where each `data-studio-node` of the document comes from. */
  origins: Record<string, { file: string; pointer: string }>;
}
