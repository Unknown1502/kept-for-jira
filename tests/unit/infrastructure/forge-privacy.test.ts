import { describe, expect, it } from 'vitest';

import { createPrivacyReporter } from '../../../src/infrastructure/forge-privacy';
import { instant } from '../../helpers/builders';

const A = '5be24ad8b1653240376955d2';
const C = '5be24ba3f91c106033269289';
const AT = instant('2026-01-01T00:00:00Z');

describe('createPrivacyReporter (covers: R2, R3)', () => {
  it('sends account ids with their stored-since time and passes valid answers through', async () => {
    const calls: unknown[] = [];
    const reporter = createPrivacyReporter((accounts) => {
      calls.push(accounts);
      return Promise.resolve([
        { accountId: C, status: 'closed' },
        { accountId: A, status: 'updated' },
      ]);
    });

    const outcome = await reporter.report([
      { accountId: A, updatedAt: AT },
      { accountId: C, updatedAt: AT },
    ]);

    expect(calls).toEqual([
      [
        { accountId: A, updatedAt: '2026-01-01T00:00:00.000Z' },
        { accountId: C, updatedAt: '2026-01-01T00:00:00.000Z' },
      ],
    ]);
    expect(outcome).toEqual({
      ok: true,
      updates: [
        { accountId: C, status: 'closed' },
        { accountId: A, status: 'updated' },
      ],
    });
  });

  it('drops malformed entries instead of acting on them', async () => {
    const reporter = createPrivacyReporter(() =>
      Promise.resolve([
        { accountId: C, status: 'deleted' },
        { accountId: 42, status: 'closed' },
        null,
        { accountId: 'system:kept', status: 'closed' },
        { accountId: A, status: 'updated' },
      ] as never),
    );
    expect(await reporter.report([{ accountId: A, updatedAt: AT }])).toEqual({
      ok: true,
      updates: [{ accountId: A, status: 'updated' }],
    });
  });

  it('reports failure when the call rejects or the answer is not a list', async () => {
    const rejecting = createPrivacyReporter(() => Promise.reject(new Error('429')));
    const notList = createPrivacyReporter(() => Promise.resolve({ accounts: [] } as never));
    expect(await rejecting.report([{ accountId: A, updatedAt: AT }])).toEqual({
      ok: false,
      reason: 'FAILED',
    });
    expect(await notList.report([{ accountId: A, updatedAt: AT }])).toEqual({
      ok: false,
      reason: 'FAILED',
    });
  });

  it('does not call Atlassian with an empty list', async () => {
    let called = false;
    const reporter = createPrivacyReporter(() => {
      called = true;
      return Promise.resolve([]);
    });
    expect(await reporter.report([])).toEqual({ ok: true, updates: [] });
    expect(called).toBe(false);
  });
});
