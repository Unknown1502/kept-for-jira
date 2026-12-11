import { invoke } from '@forge/bridge';

import type { ApiResponse } from '../application/api';

/**
 * The only way the UI talks to the backend. It sends a function name and a payload and receives
 * the server's envelope; it never sends an identity (the platform supplies it) and never reaches
 * SQL or Jira directly.
 */
export async function callApi<T>(
  name: string,
  payload: Record<string, unknown> = {},
): Promise<ApiResponse<T>> {
  try {
    return (await invoke(name, payload)) as ApiResponse<T>;
  } catch {
    return {
      ok: false,
      error: { code: 'INTERNAL', message: 'Could not reach Kept. Please try again.', field: null },
    };
  }
}
