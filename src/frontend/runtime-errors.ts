import { classifyThrown } from './diagnostics';
import type { Failure, FailureFields } from './diagnostics';

/**
 * Captures what would otherwise vanish: uncaught errors, unhandled promise rejections and scripts
 * or styles that fail to load. It only listens and reports; it never calls `preventDefault`, so the
 * browser still shows the original error in DevTools. Repeats of one fault are folded by the
 * diagnostics log (same reference), so a loop does not flood the console.
 *
 * It cannot help if the main bundle itself never loads: nothing of Kept runs then. That case is
 * seen only in the browser's Network panel.
 */
export interface ListenerTarget {
  addEventListener(type: string, listener: (event: unknown) => void, capture?: boolean): void;
  removeEventListener(type: string, listener: (event: unknown) => void, capture?: boolean): void;
}

interface ResourceTarget {
  readonly tagName: string;
  readonly src?: unknown;
  readonly href?: unknown;
}

function resourceOf(event: unknown): ResourceTarget | null {
  if (typeof event !== 'object' || event === null) return null;
  const target = (event as { target?: unknown }).target;
  if (typeof target !== 'object' || target === null) return null;
  const { tagName } = target as { tagName?: unknown };
  return typeof tagName === 'string' ? (target as ResourceTarget) : null;
}

/** The file name only: no origin, path or query, which could carry identifiers. */
function fileName(address: unknown): string {
  if (typeof address !== 'string') return 'a resource';
  const path = address.split(/[?#]/, 1)[0] ?? '';
  return path.slice(path.lastIndexOf('/') + 1) || 'a resource';
}

function runtimeFields(value: unknown): FailureFields {
  const fields = classifyThrown(value, { step: 'runtime', resolver: null, durationMs: null });
  // A generic thrown error here is a script fault, not a failed request; it is not worth retrying.
  return fields.category === 'invocation-failed'
    ? { ...fields, category: 'runtime', retryable: false }
    : fields;
}

export function installRuntimeCapture(
  target: ListenerTarget,
  report: (fields: FailureFields) => Failure,
): () => void {
  const onError = (event: unknown): void => {
    const resource = resourceOf(event);
    if (resource !== null) {
      // A failed <script>/<link>/<img>: an `error` event on the element, seen in the capture phase.
      report({
        step: 'runtime',
        category: 'asset',
        resolver: null,
        code: 'ASSET_LOAD',
        message: `Could not load ${resource.tagName.toLowerCase()} ${fileName(resource.src ?? resource.href)}.`,
        retryable: true,
        durationMs: null,
      });
      return;
    }
    const { error, message } = (event ?? {}) as { error?: unknown; message?: unknown };
    report(runtimeFields(error ?? message));
  };
  const onRejection = (event: unknown): void => {
    report(runtimeFields((event as { reason?: unknown } | null)?.reason));
  };
  target.addEventListener('error', onError, true);
  target.addEventListener('unhandledrejection', onRejection);
  return () => {
    target.removeEventListener('error', onError, true);
    target.removeEventListener('unhandledrejection', onRejection);
  };
}
