import { describe, expect, it, vi } from 'vitest';

import { callWith, readEnvelope } from '../../../src/frontend/api-core';
import type { CallEnv } from '../../../src/frontend/api-core';
import { createFailure } from '../../../src/frontend/diagnostics';
import type { FailureFields } from '../../../src/frontend/diagnostics';

function envWith(
  invoke: CallEnv['invoke'],
  over: Partial<CallEnv> = {},
): { env: CallEnv; reports: FailureFields[] } {
  const reports: FailureFields[] = [];
  let tick = 0;
  const env: CallEnv = {
    invoke,
    report: (fields) => {
      reports.push(fields);
      return createFailure(fields, new Date('2026-12-17T10:00:00Z'), 'KEPT-0000000A');
    },
    now: () => (tick += 10),
    timeoutMs: 50,
    ...over,
  };
  return { env, reports };
}

describe('readEnvelope', () => {
  it('reads success and failure envelopes and rejects anything else', () => {
    expect(readEnvelope({ ok: true, data: { a: 1 } })).toEqual({ ok: true, data: { a: 1 } });
    expect(
      readEnvelope({ ok: false, error: { code: 'FORBIDDEN', message: 'No', field: 'x' } }),
    ).toEqual({ ok: false, error: { code: 'FORBIDDEN', message: 'No', field: 'x' } });
    expect(readEnvelope({ ok: false, error: { code: 'NOT_FOUND', message: 'Gone' } })).toEqual({
      ok: false,
      error: { code: 'NOT_FOUND', message: 'Gone', field: null },
    });
    for (const bad of [
      undefined,
      null,
      'ok',
      7,
      {},
      { ok: true },
      { ok: false },
      { ok: false, error: 'x' },
      { ok: false, error: { code: 1, message: 'm' } },
      { ok: false, error: { code: 'X', message: 2 } },
    ]) {
      expect(readEnvelope(bad)).toBeNull();
    }
  });
});

describe('callWith', () => {
  it('passes a successful envelope straight through, without reporting', async () => {
    const { env, reports } = envWith(() => Promise.resolve({ ok: true, data: { me: 1 } }));
    expect(await callWith(env, 'whoAmI', {})).toEqual({ ok: true, data: { me: 1 } });
    expect(reports).toEqual([]);
  });

  it('passes ordinary refusals through untouched and does not treat them as faults', async () => {
    const refusal = {
      ok: false,
      error: { code: 'VALIDATION_FAILED', message: 'Bad', field: 'due' },
    };
    const { env, reports } = envWith(() => Promise.resolve(refusal));
    expect(await callWith(env, 'createCommitment', {})).toEqual(refusal);
    expect(reports).toEqual([]);
  });

  it('reports a rejected invoke with its resolver, step and duration', async () => {
    const { env, reports } = envWith(() => Promise.reject(new Error('platform unavailable')));
    const result = await callWith(env, 'whoAmI', {});
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('INTERNAL');
    expect(result.error.failure?.reference).toBe('KEPT-0000000A');
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      step: 'user',
      resolver: 'whoAmI',
      category: 'invocation-failed',
      retryable: true,
    });
    expect(reports[0]?.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('uses the data step for every resolver except whoAmI', async () => {
    const { env, reports } = envWith(() => Promise.reject(new Error('x')));
    await callWith(env, 'listCommitments', {});
    expect(reports[0]?.step).toBe('data');
  });

  it('reports a synchronous throw from invoke the same way', async () => {
    const { env, reports } = envWith(() => {
      throw new Error('Unable to establish a connection with the Custom UI bridge.');
    });
    const result = await callWith(env, 'whoAmI', {});
    expect(result.ok).toBe(false);
    expect(reports[0]).toMatchObject({ category: 'bridge-unavailable', retryable: false });
  });

  it('reports a resolver that never answers as a timeout', async () => {
    vi.useFakeTimers();
    try {
      const { env, reports } = envWith(() => new Promise(() => undefined), { timeoutMs: 1000 });
      const pending = callWith(env, 'listCommitments', {});
      await vi.advanceTimersByTimeAsync(1001);
      const result = await pending;
      expect(result.ok).toBe(false);
      expect(reports[0]).toMatchObject({ category: 'timeout', code: 'TIMEOUT', retryable: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports an answer that is not Kept’s envelope as invalid', async () => {
    const { env, reports } = envWith(() => Promise.resolve('<html>gateway error</html>'));
    const result = await callWith(env, 'getCommitment', {});
    expect(result.ok).toBe(false);
    expect(reports[0]).toMatchObject({ category: 'invalid-response', code: 'BAD_ENVELOPE' });
  });

  it('records the resolver’s own INTERNAL error with a reference, keeping its code and message', async () => {
    const { env, reports } = envWith(() =>
      Promise.resolve({
        ok: false,
        error: {
          code: 'INTERNAL',
          message: 'Something went wrong. Please try again.',
          field: null,
        },
      }),
    );
    const result = await callWith(env, 'getRiskQueue', {});
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('INTERNAL');
    expect(result.error.message).toBe('Something went wrong. Please try again.');
    expect(result.error.failure?.reference).toBe('KEPT-0000000A');
    expect(reports[0]).toMatchObject({
      category: 'backend-error',
      code: 'INTERNAL',
      retryable: true,
    });
  });

  it('marks UNKNOWN_FUNCTION as not retryable', async () => {
    const { env, reports } = envWith(() =>
      Promise.resolve({
        ok: false,
        error: { code: 'UNKNOWN_FUNCTION', message: 'Unknown request.', field: null },
      }),
    );
    await callWith(env, 'nope', {});
    expect(reports[0]).toMatchObject({ code: 'UNKNOWN_FUNCTION', retryable: false });
  });

  it('never puts the request payload into a report', async () => {
    const { env, reports } = envWith(() => Promise.reject(new Error('x')));
    await callWith(env, 'createCommitment', { commitment: { arr: 123456, notes: 'secret note' } });
    expect(JSON.stringify(reports)).not.toMatch(/123456|secret note/);
  });
});
