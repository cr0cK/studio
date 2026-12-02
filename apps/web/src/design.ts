import { useCallback, useEffect, useRef, useState } from 'react';
import { type ModelSnapshot, type Snapshot, watchStudio } from './api';

interface Design {
  model: ModelSnapshot;
  all: number;
  items: ReadonlyMap<string, number>;
}

export function useStudio() {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [connected, setConnected] = useState(true);
  const [design, setDesign] = useState<Design>();
  const snapshotVersion = useRef(0);

  const reloadSnapshot = useCallback(async () => {
    const version = ++snapshotVersion.current;
    try {
      const response = await fetch('/api/state');
      if (!response.ok) return;
      const next = (await response.json()) as Snapshot;
      // An SSE snapshot or a later refresh takes precedence over this response.
      if (snapshotVersion.current === version) setSnapshot(next);
    } catch {
      // The stream will continue updating the page when the server is reachable.
    }
  }, []);

  useEffect(() => {
    let current: Design | undefined;
    let request: AbortController | undefined;
    let reset = false;
    let all = 0;
    const items = new Map<string, number>();

    const refresh = async () => {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      try {
        const response = await fetch('/api/model', { signal: controller.signal });
        if (!response.ok) return;
        const model = (await response.json()) as ModelSnapshot;
        if (controller.signal.aborted) return;

        if (reset && current && model.version !== current.model.version) all = model.version;
        reset = false;
        current = { model, all, items: new Map(items) };
        setDesign(current);
      } catch {
        // Keep the model and drawing when the connection drops. The next event or reconnect retries.
      }
    };
    const stop = watchStudio({
      onSnapshot: (next) => {
        snapshotVersion.current++;
        setSnapshot(next);
      },
      onConnection: setConnected,
      onOpen: () => {
        reset = true;
        void refresh();
      },
      onDesign: (event) => {
        if (event.items === 'all') {
          all = event.version;
          items.clear();
        } else {
          for (const item of event.items) items.set(item, event.version);
        }
        void refresh();
      },
    });
    return () => {
      snapshotVersion.current++;
      stop();
      request?.abort();
    };
  }, []);

  return { snapshot, connected, design, reloadSnapshot };
}
