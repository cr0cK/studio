import { useRef, useState } from 'react';
import { postDecision } from './api';

export function useDecision(context?: string | null) {
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ context: typeof context; message: string }>();

  async function send(path: string, body: unknown) {
    if (inFlight.current) return false;
    inFlight.current = true;
    setPending(true);
    setError(undefined);
    const failure = await postDecision(path, body);
    inFlight.current = false;
    setPending(false);
    if (failure) setError({ context, message: failure });
    return failure === undefined;
  }

  return { pending, error: error?.context === context ? error?.message : undefined, send };
}
