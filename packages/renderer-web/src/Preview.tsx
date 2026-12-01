import type { Token } from '@studio/core';

/** Placeholder: previews one design token. */
export function Preview({ name, token }: { name: string; token: Token }) {
  return (
    <div data-token={name}>
      {name}: {String(token.$value)}
    </div>
  );
}
