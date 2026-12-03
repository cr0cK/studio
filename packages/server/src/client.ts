import { readSession, type Session, sessionAlive } from './session.js';

/** A call to the studio server that failed: `{ code, message }`, as the MCP tools report it. */
export interface CallError {
  code: string;
  message: string;
}

export type CallResult = { ok: true; value: unknown } | { ok: false; error: CallError };

/** The running studio of a `design/.studio/`, or why there is none. */
export function currentSession(studioDir: string): Session | { error: CallError } {
  const session = readSession(studioDir);
  if (!session) {
    return { error: { code: 'no-studio', message: 'no studio is running here: run studio up' } };
  }
  if (!sessionAlive(session.pid)) {
    return {
      error: {
        code: 'stale-session',
        message: 'the studio that wrote session.json has stopped: run studio up',
      },
    };
  }
  return session;
}

export const baseOf = (session: Session) => `http://127.0.0.1:${session.port}`;
export const bearer = (session: Session) => ({ authorization: `Bearer ${session.token}` });

/** One call of a bearer-only API with a known session or the current session on disk. */
export async function callStudio(
  source: string | Session,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<CallResult> {
  const session = typeof source === 'string' ? currentSession(source) : source;
  if ('error' in session) return { ok: false, error: session.error };
  try {
    const res = await fetch(`${baseOf(session)}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...bearer(session),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(signal ? { signal } : {}),
    });
    if (res.status === 204) return { ok: true, value: undefined };
    const text = await res.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    if (res.ok) return { ok: true, value: parsed };
    const error = (parsed as { error?: Partial<CallError> } | undefined)?.error;
    return {
      ok: false,
      error: {
        code: error?.code ?? `http-${res.status}`,
        message: error?.message ?? `the studio server answered ${res.status}`,
      },
    };
  } catch (error) {
    if (signal?.aborted) return { ok: false, error: { code: 'aborted', message: 'aborted' } };
    return {
      ok: false,
      error: {
        code: 'unreachable',
        message: `the studio server does not answer: ${(error as Error).message}`,
      },
    };
  }
}
