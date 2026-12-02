import { useEffect, useState } from 'react';
import type { Iteration, Review } from './api';

export function useReview(iteration: Iteration | undefined, connected: boolean) {
  const { id, ready, snapshot } = iteration ?? {};
  const identity = id === undefined ? undefined : JSON.stringify([id, ready, snapshot]);
  const [result, setResult] = useState<{ request: string; review?: Review; error?: string }>();
  const [retry, setRetry] = useState(0);
  const request = identity && JSON.stringify([identity, retry]);

  useEffect(() => {
    if (!request || !connected) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ iteration: String(id), snapshot: snapshot ?? '' });
    void (async () => {
      try {
        const response = await fetch(`/api/iteration/review?${query}`, {
          signal: controller.signal,
        });
        if (!response.ok) {
          const result = await response.json();
          throw new Error(result.error?.message ?? 'Couldn’t load the review.');
        }
        const review = (await response.json()) as Review;
        if (review.snapshot !== snapshot) throw new Error('The review changed');
        if (!controller.signal.aborted) setResult({ request, review });
      } catch (error) {
        if (!controller.signal.aborted)
          setResult({
            request,
            error: error instanceof Error ? error.message : 'Couldn’t load the review.',
          });
      }
    })();
    return () => controller.abort();
  }, [request, id, connected, snapshot]);

  return {
    identity,
    result: result?.request === request ? result : undefined,
    reload: () => setRetry((n) => n + 1),
  };
}
