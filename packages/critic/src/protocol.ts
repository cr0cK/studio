import type { RenderFailure, RenderInput } from '@studio/renderer-web';

export interface Viewport {
  id: string;
  width: number;
  height: number;
}

export type WorkerRequest =
  | {
      type: 'init';
      files: Record<string, string>;
      fonts: Record<string, string>;
      /** Where the kit bundles are written; the parent removes it. */
      kitDir: string;
      /** The clock and the randomness are fixed before the kit loads (HOF §1). */
      deterministic: boolean;
    }
  | { type: 'reload'; id: number; files: Record<string, string> }
  | {
      type: 'render';
      id: number;
      /** A page id or a synthetic page id: `@layout`, `@kit:<Name>`, `@entity:<Name>`. */
      pageId: string;
      stateIndex: number;
      viewport: Viewport;
      theme: 'light' | 'dark';
      /** A stress set drawn in place of `typical`. */
      fixture?: string | undefined;
      outlineNodes?: string[];
      withLayout: boolean;
      frame?: boolean | undefined;
      /** A reference of a handoff bundle (HOF §6). */
      reference?: RenderInput['reference'];
      /** The file an action to a state leads to. */
      hrefs: Record<string, string>;
      fontUrls?: Record<string, string>;
    };

export type WorkerResponse =
  | { type: 'ready'; buildErrors: Record<string, string> }
  | {
      type: 'rendered';
      id: number;
      html: string;
      failures: RenderFailure[];
      origins: Record<string, { file: string; pointer: string }>;
    }
  | { type: 'reloaded'; id: number }
  | { type: 'error'; id: number; message: string }
  | { type: 'init-error'; message: string };
