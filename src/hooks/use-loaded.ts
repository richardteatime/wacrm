'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * What `load` gives, and again whenever `version` changes or people come
 * back to the page: a colleague may have been at it, or it is another day.
 * Null when there is nothing to load from yet.
 */
export function useLoaded<T>(
  load: (() => Promise<T>) | null,
  version?: unknown
): { data: T | null; hasFailed: boolean; reload: () => Promise<void> } {
  const [data, setData] = useState<T | null>(null);
  const [hasFailed, setHasFailed] = useState(false);
  // A slow answer must not take the place of a later one.
  const latest = useRef(0);

  const reload = useCallback(async () => {
    if (!load) return;
    const mine = ++latest.current;
    try {
      const loaded = await load();
      if (mine !== latest.current) return;
      setData(loaded);
      setHasFailed(false);
    } catch (err) {
      if (mine !== latest.current) return;
      console.error('[load] failed:', err);
      setHasFailed(true);
    }
  }, [load]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reload();
    const onReturn = () => {
      if (document.visibilityState === 'visible') void reload();
    };
    document.addEventListener('visibilitychange', onReturn);
    return () => document.removeEventListener('visibilitychange', onReturn);
  }, [reload, version]);

  return { data, hasFailed, reload };
}
