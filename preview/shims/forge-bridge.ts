/** LOCAL PREVIEW ONLY: `invoke` is answered by the real application layer over in-memory fakes. */
import { currentBackend } from '../backend';

export async function invoke(
  name: string,
  payload: Record<string, unknown> = {},
): Promise<unknown> {
  return currentBackend().invoke(name, payload);
}

export const events = {
  on(): Promise<{ unsubscribe: () => void }> {
    return Promise.resolve({ unsubscribe: () => undefined });
  },
};
