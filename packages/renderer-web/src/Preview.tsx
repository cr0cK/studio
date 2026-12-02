/** Placeholder: a design token, as the preview reads it. */
export interface Token {
  $type: string;
  $value: unknown;
}

/** Placeholder: previews one design token. */
export function Preview({ name, token }: { name: string; token: Token }) {
  return (
    <div data-token={name}>
      {name}: {String(token.$value)}
    </div>
  );
}
