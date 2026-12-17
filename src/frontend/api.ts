import { invoke } from '@forge/bridge';

import { callWith } from './api-core';
import type { ClientResponse } from './api-core';
import { report } from './report';

/** A resolver that has not answered after this long is reported as a timeout, not left spinning. */
const CALL_TIMEOUT_MS = 30_000;

/**
 * The only way the UI talks to the backend. It sends a function name and a payload and receives
 * the server's envelope; it never sends an identity (the platform supplies it) and never reaches
 * SQL or Jira directly. A failed call carries a `failure` (resolver, code, reference); see
 * `api-core.ts`.
 */
export function callApi<T>(
  name: string,
  payload: Record<string, unknown> = {},
): Promise<ClientResponse<T>> {
  return callWith<T>(
    {
      invoke: (fn, body) => invoke(fn, body),
      report,
      now: () => Date.now(),
      timeoutMs: CALL_TIMEOUT_MS,
    },
    name,
    payload,
  );
}
