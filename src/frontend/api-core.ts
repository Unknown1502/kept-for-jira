import type { ApiResponse } from '../application/api';
import { classifyThrown, timeoutFailure, userMessage } from './diagnostics';
import type { Failure, FailureFields, FailureStep } from './diagnostics';

/**
 * The UI-to-resolver call, without the Forge bridge import so it can be tested. It keeps what the
 * old wrapper threw away: which resolver failed, how, how long it took, and a reference. The
 * caller still receives Kept's own envelope; a failure is the same shape with a `failure` added.
 */
export type Invoke = (name: string, payload: Record<string, unknown>) => Promise<unknown>;

export interface CallEnv {
  readonly invoke: Invoke;
  readonly report: (fields: FailureFields) => Failure;
  readonly now: () => number;
  readonly timeoutMs: number;
}

/** The error of a failed call. `failure` is present when the problem was not the user's input. */
export type ClientError = Extract<ApiResponse, { ok: false }>['error'] & {
  readonly failure?: Failure;
};

/** Kept's envelope as the UI receives it: a failed call may carry a `failure` (reference etc.). */
export type ClientResponse<T> = { ok: true; data: T } | { ok: false; error: ClientError };

type Envelope<T> = ClientResponse<T>;

/** Reads the resolver's answer without trusting its shape. `null` means "not Kept's envelope". */
export function readEnvelope<T>(raw: unknown): Envelope<T> | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const value = raw as Record<string, unknown>;
  if (value['ok'] === true && 'data' in value) return { ok: true, data: value['data'] as T };
  if (value['ok'] !== false) return null;
  const error = value['error'];
  if (typeof error !== 'object' || error === null) return null;
  const { code, message, field } = error as Record<string, unknown>;
  if (typeof code !== 'string' || typeof message !== 'string') return null;
  return {
    ok: false,
    error: {
      code: code as ClientError['code'],
      message,
      field: typeof field === 'string' ? field : null,
    },
  };
}

function stepFor(name: string): FailureStep {
  return name === 'whoAmI' ? 'user' : 'data';
}

function failed<T>(failure: Failure): ClientResponse<T> {
  const error: ClientError = {
    code: 'INTERNAL',
    message: userMessage(failure),
    field: null,
    failure,
  };
  return { ok: false, error };
}

async function settle(
  work: Promise<unknown>,
  timeoutMs: number,
): Promise<{ kind: 'value'; value: unknown } | { kind: 'timeout' }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ kind: 'timeout' }>((resolve) => {
    timer = setTimeout(() => {
      resolve({ kind: 'timeout' });
    }, timeoutMs);
  });
  try {
    return await Promise.race([work.then((value) => ({ kind: 'value' as const, value })), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function callWith<T>(
  env: CallEnv,
  name: string,
  payload: Record<string, unknown>,
): Promise<ClientResponse<T>> {
  const step = stepFor(name);
  const started = env.now();
  const elapsed = (): number => Math.max(0, env.now() - started);
  let outcome: Awaited<ReturnType<typeof settle>>;
  try {
    outcome = await settle(env.invoke(name, payload), env.timeoutMs);
  } catch (error) {
    return failed(
      env.report(classifyThrown(error, { step, resolver: name, durationMs: elapsed() })),
    );
  }
  if (outcome.kind === 'timeout') {
    return failed(env.report(timeoutFailure({ step, resolver: name }, elapsed())));
  }
  const envelope = readEnvelope<T>(outcome.value);
  if (envelope === null) {
    return failed(
      env.report({
        step,
        resolver: name,
        durationMs: elapsed(),
        category: 'invalid-response',
        code: 'BAD_ENVELOPE',
        message: 'The resolver answered with an unexpected response.',
        retryable: true,
      }),
    );
  }
  if (envelope.ok) return envelope;
  // Ordinary refusals (validation, permission, not found) are the user's to read, not faults. Only
  // the resolver's own generic failures are recorded, so they get a reference to quote.
  if (envelope.error.code === 'INTERNAL' || envelope.error.code === 'UNKNOWN_FUNCTION') {
    const failure = env.report({
      step,
      resolver: name,
      durationMs: elapsed(),
      category: 'backend-error',
      code: envelope.error.code,
      message: envelope.error.message,
      retryable: envelope.error.code === 'INTERNAL',
    });
    return { ok: false, error: { ...envelope.error, failure } };
  }
  return envelope;
}
