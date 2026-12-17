import { useCallback, useEffect, useRef, useState } from 'react';

import type { ClientResponse } from './api-core';
import type { Failure } from './diagnostics';

export interface RemoteError {
  readonly code: string;
  readonly message: string;
  /** Present when the call itself failed; carries the support reference. */
  readonly failure?: Failure;
}

export interface Remote<T> {
  /** The last successful response. It is kept when a later refresh fails (see `error`). */
  readonly data: T | null;
  /** The last failure, cleared by the next success. `data` may still hold older good data. */
  readonly error: RemoteError | null;
  /** True while a request is in flight, including a refresh that keeps showing `data`. */
  readonly loading: boolean;
  /** When `data` was loaded, for "last known data" notices. */
  readonly loadedAt: string | null;
  readonly reload: () => void;
}

const STAMP: Intl.DateTimeFormatOptions = {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
};

/**
 * Loads one read model. Changing `key` (a new filter, a new commitment) reloads; the previous data
 * stays on screen until the new data arrives, and a failed refresh keeps the last good data so the
 * screen can label it instead of going blank. Answers that arrive out of order are dropped.
 */
export function useRemote<T>(fetcher: () => Promise<ClientResponse<T>>, key: string): Remote<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<RemoteError | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadedAt, setLoadedAt] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const latest = useRef(fetcher);
  latest.current = fetcher;
  const sequence = useRef(0);

  useEffect(() => {
    const mine = ++sequence.current;
    setLoading(true);
    void latest.current().then((r) => {
      if (mine !== sequence.current) return;
      setLoading(false);
      if (r.ok) {
        setData(r.data);
        setError(null);
        setLoadedAt(new Date().toLocaleString('en-US', STAMP));
      } else {
        setError(r.error);
      }
    });
  }, [key, nonce]);

  const reload = useCallback(() => {
    setNonce((n) => n + 1);
  }, []);
  return { data, error, loading, loadedAt, reload };
}
