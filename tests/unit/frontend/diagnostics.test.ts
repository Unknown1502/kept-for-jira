import { describe, expect, it } from 'vitest';

import {
  DiagnosticsLog,
  classifyThrown,
  createFailure,
  formatDiagnostics,
  referenceFrom,
  sanitize,
  timeoutFailure,
  userMessage,
} from '../../../src/frontend/diagnostics';
import type { Failure, FailureFields } from '../../../src/frontend/diagnostics';

const CTX = { step: 'user', resolver: 'whoAmI', durationMs: 12 } as const;

function fields(over: Partial<FailureFields> = {}): FailureFields {
  return {
    step: 'user',
    category: 'invocation-failed',
    resolver: 'whoAmI',
    code: 'Error',
    message: 'boom',
    retryable: true,
    durationMs: 5,
    ...over,
  };
}

function failure(over: Partial<FailureFields> = {}, ref = 'KEPT-00000001'): Failure {
  return createFailure(fields(over), new Date('2026-12-17T10:00:00Z'), ref);
}

describe('sanitize', () => {
  it('drops URL queries and fragments but keeps the path', () => {
    expect(sanitize('GET https://x.example/a/b?token=abc#frag failed')).toBe(
      'GET https://x.example/a/b failed',
    );
  });

  it('hides mail addresses, bearer credentials and long opaque tokens', () => {
    const text = sanitize(
      'user a.b@corp.example sent Bearer abcdefgh12345678 with id AAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    );
    expect(text).not.toContain('corp.example');
    expect(text).not.toContain('abcdefgh12345678');
    expect(text).not.toContain('AAAAAAAAAAAAAAAAAAAAAAAA');
    expect(text).toContain('[address]');
    expect(text).toContain('[credential]');
    expect(text).toContain('[token]');
  });

  it('collapses whitespace, bounds the length and tolerates non-strings', () => {
    expect(sanitize('a\n\n  b')).toBe('a b');
    expect(sanitize('x '.repeat(500)).length).toBeLessThanOrEqual(200);
    expect(sanitize(undefined)).toBe('');
    expect(sanitize(42)).toBe('');
  });
});

describe('references', () => {
  it('formats four bytes as KEPT- plus 8 upper-case hex characters', () => {
    expect(referenceFrom(Uint8Array.from([0x3f, 0xa9, 0x1c, 0x20]))).toBe('KEPT-3FA91C20');
    expect(referenceFrom([1])).toBe('KEPT-01000000');
  });
});

describe('classifyThrown', () => {
  it('recognises a missing Forge bridge as not retryable', () => {
    const f = classifyThrown(
      new Error('Unable to establish a connection with the Custom UI bridge.'),
      CTX,
    );
    expect(f).toMatchObject({
      category: 'bridge-unavailable',
      code: 'NO_BRIDGE',
      retryable: false,
    });
  });

  it('recognises failed module loads as assets, and rate limits as retryable', () => {
    expect(
      classifyThrown(
        new TypeError('Failed to fetch dynamically imported module: https://a/b.js?x=1'),
        {
          ...CTX,
          step: 'runtime',
        },
      ),
    ).toMatchObject({ category: 'asset', code: 'MODULE_LOAD', retryable: true });
    expect(
      classifyThrown(new Error('Resolver calls are rate limited at 500req/25s'), CTX),
    ).toMatchObject({ code: 'RATE_LIMITED', retryable: true });
  });

  it('keeps only a sanitised message and the error name for anything else', () => {
    const f = classifyThrown(new RangeError('bad value for jane@corp.example'), CTX);
    expect(f.category).toBe('invocation-failed');
    expect(f.code).toBe('RangeError');
    expect(f.message).not.toContain('jane@');
    expect(f.resolver).toBe('whoAmI');
    expect(f.durationMs).toBe(12);
  });

  it('copes with thrown strings and values that are not errors', () => {
    expect(classifyThrown('plain text', CTX).message).toBe('plain text');
    expect(classifyThrown(undefined, CTX).message).toBe('The request to Kept did not complete.');
    expect(classifyThrown(undefined, CTX).code).toBe('undefined');
  });
});

describe('timeoutFailure and userMessage', () => {
  it('describes a timeout as retryable with its duration', () => {
    expect(timeoutFailure({ step: 'data', resolver: 'listCommitments' }, 30000)).toMatchObject({
      category: 'timeout',
      code: 'TIMEOUT',
      retryable: true,
      durationMs: 30000,
    });
  });

  it('words every category for a person', () => {
    const cats = [
      'bridge-unavailable',
      'timeout',
      'invalid-response',
      'asset',
      'render',
      'invocation-failed',
      'backend-error',
      'runtime',
    ] as const;
    for (const category of cats) expect(userMessage({ category }).length).toBeGreaterThan(10);
    expect(userMessage({ category: 'bridge-unavailable' })).toContain('Apps menu');
  });
});

describe('DiagnosticsLog', () => {
  it('folds a repeat of the same failure inside the window into the first report', () => {
    const log = new DiagnosticsLog(20, 5000);
    const first = log.record(failure({}, 'KEPT-AAAAAAAA'), 1000);
    const again = log.record(failure({}, 'KEPT-BBBBBBBB'), 2000);
    expect(first.duplicate).toBe(false);
    expect(again).toMatchObject({ duplicate: true });
    expect(again.failure.reference).toBe('KEPT-AAAAAAAA');
    expect(log.recent()).toHaveLength(1);
  });

  it('records the same failure again once the window has passed, and distinct ones always', () => {
    const log = new DiagnosticsLog(20, 5000);
    log.record(failure({}, 'KEPT-AAAAAAAA'), 1000);
    expect(log.record(failure({}, 'KEPT-BBBBBBBB'), 7000).duplicate).toBe(false);
    expect(
      log.record(failure({ resolver: 'getCommitment' }, 'KEPT-CCCCCCCC'), 7001).duplicate,
    ).toBe(false);
    expect(log.recent().map((f) => f.reference)).toEqual([
      'KEPT-AAAAAAAA',
      'KEPT-BBBBBBBB',
      'KEPT-CCCCCCCC',
    ]);
  });

  it('keeps only the most recent entries', () => {
    const log = new DiagnosticsLog(2, 0);
    log.record(failure({ code: 'A' }, 'KEPT-00000001'), 1);
    log.record(failure({ code: 'B' }, 'KEPT-00000002'), 2);
    log.record(failure({ code: 'C' }, 'KEPT-00000003'), 3);
    expect(log.recent().map((f) => f.code)).toEqual(['B', 'C']);
  });
});

describe('formatDiagnostics', () => {
  it('lists fixed safe fields only', () => {
    const text = formatDiagnostics([failure({}, 'KEPT-3FA91C20')], {
      version: '0.1.0',
      environment: 'DEVELOPMENT',
    });
    expect(text).toContain('Application version: 0.1.0');
    expect(text).toContain('Environment: DEVELOPMENT');
    expect(text).toContain('Reference: KEPT-3FA91C20');
    expect(text).toContain('Time: 2026-12-17T10:00:00.000Z');
    expect(text).toContain('Resolver: whoAmI');
    expect(text).toContain('Duration: 5 ms');
  });

  it('says so when nothing failed and marks missing fields n/a', () => {
    expect(formatDiagnostics([], { version: 'dev', environment: 'unknown' })).toContain(
      'No failures recorded',
    );
    const text = formatDiagnostics([failure({ resolver: null, code: null, durationMs: null })], {
      version: 'dev',
      environment: 'unknown',
    });
    expect(text).toContain('Resolver: n/a');
    expect(text).toContain('Code: n/a');
    expect(text).toContain('Duration: n/a');
  });
});
