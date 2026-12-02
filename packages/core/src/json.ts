export type JsonParse = { ok: true; value: unknown } | { ok: false; line: number; message: string };

/**
 * Parses JSON and, when it is malformed, says on which line. The line comes from an own strict
 * scanner, so it does not depend on the wording of the engine's error message.
 */
export function parseJson(text: string): JsonParse {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (error) {
    const found = scan(text);
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, line: found?.line ?? 1, message: found?.message ?? message };
  }
}

function scan(text: string): { line: number; message: string } | undefined {
  let i = 0;
  const lineAt = (pos: number) => {
    let line = 1;
    for (let k = 0; k < pos && k < text.length; k++) if (text[k] === '\n') line++;
    return line;
  };
  function fail(message: string, pos = i): never {
    throw Object.assign(new Error(message), { line: lineAt(pos) });
  }
  const ws = () => {
    while (i < text.length && ' \t\r\n'.includes(text[i] as string)) i++;
  };
  const literal = (word: string) => {
    if (text.startsWith(word, i)) i += word.length;
    else fail(`Unexpected token, expected ${word}`);
  };
  const str = () => {
    i++;
    while (i < text.length) {
      const c = text[i] as string;
      if (c === '"') {
        i++;
        return;
      }
      if (c < ' ') fail('Bad control character in string');
      if (c === '\\') {
        const e = text[i + 1];
        if (e === undefined || !'"\\/bfnrtu'.includes(e))
          fail('Bad escaped character in string', i);
        if (e === 'u' && !/^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6)))
          fail('Bad Unicode escape', i);
        i++;
      }
      i++;
    }
    fail('Unterminated string');
  };
  const value = (): void => {
    ws();
    const c = text[i];
    if (c === undefined) fail('Unexpected end of JSON input');
    if (c === '{') {
      i++;
      ws();
      if (text[i] === '}') {
        i++;
        return;
      }
      for (;;) {
        ws();
        if (text[i] !== '"') fail('Expected a property name in double quotes');
        str();
        ws();
        if (text[i] !== ':') fail("Expected ':' after the property name");
        i++;
        value();
        ws();
        if (text[i] === ',') {
          i++;
          continue;
        }
        if (text[i] === '}') {
          i++;
          return;
        }
        fail("Expected ',' or '}' after the property value");
      }
    }
    if (c === '[') {
      i++;
      ws();
      if (text[i] === ']') {
        i++;
        return;
      }
      for (;;) {
        value();
        ws();
        if (text[i] === ',') {
          i++;
          continue;
        }
        if (text[i] === ']') {
          i++;
          return;
        }
        fail("Expected ',' or ']' after the array element");
      }
    }
    if (c === '"') {
      str();
      return;
    }
    if (c === 't' || c === 'f' || c === 'n') {
      literal(c === 't' ? 'true' : c === 'f' ? 'false' : 'null');
      return;
    }
    const m = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i));
    if (!m) fail(`Unexpected token ${c}`);
    i += m[0].length;
  };
  try {
    value();
    ws();
    if (i < text.length) fail('Unexpected content after the JSON value');
  } catch (error) {
    const e = error as Error & { line: number };
    return { line: e.line, message: e.message };
  }
  return undefined;
}
