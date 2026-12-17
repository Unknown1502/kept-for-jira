import { classifyThrown } from './diagnostics';
import type { Failure, FailureFields } from './diagnostics';

/**
 * Turns on Jira's host theming (`view.theme.enable()`), which makes Atlassian's colour tokens and
 * the light/dark mode attribute available to the page. It runs before React mounts so the first
 * paint already uses the right theme. It can never block or break start-up: outside Forge it is
 * simply unavailable, and a host that does not answer is given up on after `timeoutMs`.
 */
export type ThemeOutcome = 'enabled' | 'unavailable' | 'timeout';

export async function enableHostTheme(
  enable: () => Promise<void>,
  timeoutMs: number,
  report: (fields: FailureFields) => Failure,
): Promise<ThemeOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      resolve('timeout');
    }, timeoutMs);
  });
  try {
    const work = Promise.resolve()
      .then(enable)
      .then(() => 'enabled' as const);
    const outcome = await Promise.race([work, timeout]);
    if (outcome === 'timeout') {
      // The late answer, if it ever comes, must not become an unhandled rejection.
      work.catch(() => undefined);
    }
    return outcome;
  } catch (error) {
    const fields = classifyThrown(error, { step: 'theme', resolver: null, durationMs: null });
    // Outside Forge there is no bridge; that is expected and not worth a console line.
    if (fields.category !== 'bridge-unavailable') report(fields);
    return 'unavailable';
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
