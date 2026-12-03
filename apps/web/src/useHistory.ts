import { useEffect, useState } from 'react';
import type { HistoryCommit, HistoryEntry } from './api';

async function readHistory<T>(response: Response): Promise<T> {
  if (response.ok) return response.json() as Promise<T>;
  const result = await response.json().catch(() => undefined);
  throw new Error(result?.error?.message ?? `Studio answered ${response.status}.`);
}

function message(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

export function useHistory(
  commit: string | undefined,
  refreshKey: string,
  connected: boolean,
  onGone: (commit: string) => void,
) {
  const [list, setList] = useState<{ request?: string; entries?: HistoryEntry[]; error?: string }>(
    {},
  );
  const [result, setResult] = useState<{
    request: string;
    commit: string;
    detail?: HistoryCommit;
    error?: string;
  }>();
  const [attempt, setAttempt] = useState(0);
  const request = JSON.stringify([refreshKey, attempt]);

  useEffect(() => {
    if (!connected) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      try {
        const response = await fetch('/api/history', { signal });
        const { entries } = await readHistory<{ entries: HistoryEntry[] }>(response);
        if (!signal.aborted) setList({ request, entries });
      } catch (error) {
        if (!signal.aborted) {
          setList((current) => ({
            ...current,
            request,
            error: message(error, 'Couldn’t load history.'),
          }));
        }
      }
    })();
    return () => controller.abort();
  }, [request, connected]);

  useEffect(() => {
    if (!commit || !connected) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      try {
        const response = await fetch(`/api/history/commit?${new URLSearchParams({ commit })}`, {
          signal,
        });
        if (signal.aborted) return;
        if (response.status === 404) {
          setResult(undefined);
          onGone(commit);
          return;
        }
        const detail = await readHistory<HistoryCommit>(response);
        if (!signal.aborted) setResult({ request, commit, detail });
      } catch (error) {
        if (!signal.aborted) {
          setResult({ request, commit, error: message(error, 'Couldn’t load the commit.') });
        }
      }
    })();
    return () => controller.abort();
  }, [commit, request, connected, onGone]);

  const selected = result?.commit === commit ? result : undefined;
  return {
    entries: list.entries,
    listError: list.request === request ? list.error : undefined,
    detail: selected?.detail,
    detailError: selected?.request === request ? selected.error : undefined,
    reload: () => setAttempt((n) => n + 1),
  };
}
