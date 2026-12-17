import { describe, expect, it, vi } from 'vitest';

import { createFailure } from '../../../src/frontend/diagnostics';
import type { FailureFields } from '../../../src/frontend/diagnostics';
import { FRESH, runStartup } from '../../../src/frontend/startup';
import type { Me, StartupDeps, StartupStep } from '../../../src/frontend/startup';

const ME: Me = { isEditor: true, isAdmin: false, currency: 'USD', timeZone: 'UTC' };

function deps(over: Partial<StartupDeps> = {}): StartupDeps & { reports: FailureFields[] } {
  const reports: FailureFields[] = [];
  return {
    getContext: vi.fn(() =>
      Promise.resolve({ extension: { type: 'jira:globalPage' }, environmentType: 'DEVELOPMENT' }),
    ),
    whoAmI: vi.fn(() => Promise.resolve({ ok: true as const, data: ME })),
    report: (fields) => {
      reports.push(fields);
      return createFailure(fields, new Date('2026-12-17T10:00:00Z'), 'KEPT-0000000B');
    },
    ...over,
    reports,
  };
}

const noStep = (): void => undefined;

describe('runStartup', () => {
  it('opens the full app after context and user are known, announcing each step in order', async () => {
    const d = deps();
    const steps: StartupStep[] = [];
    const result = await runStartup(d, FRESH, (s) => steps.push(s));
    expect(steps).toEqual(['context', 'user']);
    expect(result).toMatchObject({ ok: true, surface: 'page', environment: 'DEVELOPMENT', me: ME });
  });

  it('maps the issue panel and the portal module without asking who the user is', async () => {
    for (const [type, surface] of [
      ['jira:issueContext', 'panel'],
      ['jiraServiceManagement:portalRequestDetail', 'portal'],
    ] as const) {
      const d = deps({ getContext: () => Promise.resolve({ extension: { type } }) });
      const result = await runStartup(d, FRESH, noStep);
      expect(result).toMatchObject({ ok: true, surface, me: null });
      expect(d.whoAmI).not.toHaveBeenCalled();
    }
  });

  it('treats an unknown module type as the full app and a missing environment as unknown', async () => {
    const d = deps({
      getContext: () => Promise.resolve({ extension: { type: 'something:else' } }),
    });
    expect(await runStartup(d, FRESH, noStep)).toMatchObject({
      surface: 'page',
      environment: 'unknown',
    });
  });

  it('fails at the context step, reporting it, instead of silently showing the wrong screen', async () => {
    const d = deps({
      getContext: () =>
        Promise.reject(new Error('Unable to establish a connection with the Custom UI bridge.')),
    });
    const result = await runStartup(d, FRESH, noStep);
    expect(result).toMatchObject({ ok: false, step: 'context' });
    expect(d.reports[0]).toMatchObject({ step: 'context', category: 'bridge-unavailable' });
    expect(d.whoAmI).not.toHaveBeenCalled();
  });

  it('fails when the context is not an object', async () => {
    const d = deps({ getContext: () => Promise.resolve(undefined) });
    expect(await runStartup(d, FRESH, noStep)).toMatchObject({ ok: false, step: 'context' });
    expect(d.reports[0]).toMatchObject({ category: 'invalid-response', code: 'BAD_CONTEXT' });
  });

  it('fails at the user step with the resolver failure, and keeps the context for the retry', async () => {
    const failure = createFailure(
      {
        step: 'user',
        category: 'invocation-failed',
        resolver: 'whoAmI',
        code: 'Error',
        message: 'x',
        retryable: true,
        durationMs: 3,
      },
      new Date('2026-12-17T10:00:00Z'),
      'KEPT-0000000C',
    );
    const d = deps({
      whoAmI: () =>
        Promise.resolve({
          ok: false as const,
          error: { code: 'INTERNAL' as const, message: 'm', field: null, failure },
        }),
    });
    const result = await runStartup(d, FRESH, noStep);
    expect(result).toMatchObject({ ok: false, step: 'user' });
    if (result.ok) return;
    expect(result.failure.reference).toBe('KEPT-0000000C');
    expect(result.progress.context).toMatchObject({ surface: 'page' });
    expect(d.reports).toEqual([]);
  });

  it('records a refusal that carries no failure (for example a permission error)', async () => {
    const d = deps({
      whoAmI: () =>
        Promise.resolve({
          ok: false as const,
          error: { code: 'FORBIDDEN' as const, message: 'You must be signed in.', field: null },
        }),
    });
    const result = await runStartup(d, FRESH, noStep);
    expect(result).toMatchObject({ ok: false, step: 'user' });
    expect(d.reports[0]).toMatchObject({ resolver: 'whoAmI', code: 'FORBIDDEN', retryable: false });
  });

  it('retries only the failed step: a successful context is not asked for again', async () => {
    let calls = 0;
    const d = deps({
      whoAmI: () => {
        calls += 1;
        return Promise.resolve(
          calls === 1
            ? {
                ok: false as const,
                error: { code: 'INTERNAL' as const, message: 'm', field: null },
              }
            : { ok: true as const, data: ME },
        );
      },
    });
    const first = await runStartup(d, FRESH, noStep);
    expect(first.ok).toBe(false);
    const steps: StartupStep[] = [];
    const second = await runStartup(d, first.progress, (s) => steps.push(s));
    expect(second).toMatchObject({ ok: true, me: ME });
    expect(d.getContext).toHaveBeenCalledTimes(1);
    expect(steps).toEqual(['user']);
  });

  it('does nothing when everything is already known', async () => {
    const d = deps();
    const first = await runStartup(d, FRESH, noStep);
    const steps: StartupStep[] = [];
    await runStartup(d, first.progress, (s) => steps.push(s));
    expect(steps).toEqual([]);
    expect(d.whoAmI).toHaveBeenCalledTimes(1);
  });
});
