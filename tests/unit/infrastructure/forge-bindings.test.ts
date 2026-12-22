/**
 * The thin Forge-bound wrappers, tested against mocked `@forge/sql` / `@forge/api`. This proves how
 * the wrappers call the platform (bound parameters, one statement, error mapping, scoped identity),
 * not that Forge accepts the calls — that needs a live site and stays BLOCKED.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const execute = vi.fn();
const bindParams = vi.fn();
const prepare = vi.fn();
vi.mock('@forge/sql', () => ({
  sql: { prepare: (q: string): unknown => prepare(q) },
}));

const requestJira = vi.fn();
vi.mock('@forge/api', () => ({
  asUser: () => ({ requestJira }),
  // mirror the real tag: values are URL-encoded into the path
  route: (strings: TemplateStringsArray, ...values: unknown[]) =>
    strings.reduce(
      (acc, part, i) =>
        acc + part + (i < values.length ? encodeURIComponent(String(values[i])) : ''),
      '',
    ),
}));

import { createForgeJiraIdentity } from '../../../src/infrastructure/jira/forge-jira-identity';
import { createForgeSqlExecutor } from '../../../src/infrastructure/forge-sql/sql-executor';
import {
  createNotConnectedFacts,
  NotConnectedError,
  notConnectedIssues,
  notConnectedNotifier,
  notConnectedPropertyWriter,
  notConnectedQueue,
} from '../../../src/infrastructure/not-connected';
import { createLogger } from '../../../src/functions/deps';
import { instant } from '../../helpers/builders';

beforeEach(() => {
  execute.mockReset();
  bindParams.mockReset().mockReturnValue({ execute });
  prepare.mockReset().mockReturnValue({ bindParams });
  requestJira.mockReset();
});

describe('createForgeSqlExecutor', () => {
  it('binds parameters on a prepared statement and never inlines them', async () => {
    execute.mockResolvedValue({ rows: [{ id: 1 }] });
    const rows = await createForgeSqlExecutor().query('SELECT * FROM commitment WHERE id = ?', [
      'a',
    ]);
    expect(prepare).toHaveBeenCalledWith('SELECT * FROM commitment WHERE id = ?');
    expect(bindParams).toHaveBeenCalledWith('a');
    expect(rows).toEqual([{ id: 1 }]);
  });

  it('returns no rows for a non-array result and reads affectedRows for writes', async () => {
    execute.mockResolvedValueOnce({ rows: undefined });
    expect(await createForgeSqlExecutor().query('SELECT 1', [])).toEqual([]);
    execute.mockResolvedValueOnce({ rows: { affectedRows: 3 } });
    expect(await createForgeSqlExecutor().execute('UPDATE t SET a = ?', [1])).toEqual({
      affectedRows: 3,
    });
    execute.mockResolvedValueOnce({ rows: { affectedRows: '2' } });
    expect((await createForgeSqlExecutor().execute('UPDATE t SET a = ?', [1])).affectedRows).toBe(
      2,
    );
    execute.mockResolvedValueOnce({ rows: {} });
    expect((await createForgeSqlExecutor().execute('UPDATE t SET a = ?', [1])).affectedRows).toBe(
      0,
    );
  });

  it('maps failures to PersistenceError without forwarding the driver message', async () => {
    execute.mockRejectedValue({
      code: 'SQL_EXECUTION_ERROR',
      message: "Duplicate entry 'Acme 24000000'",
    });
    const error: unknown = await createForgeSqlExecutor()
      .execute('INSERT INTO t VALUES (?)', ['x'])
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ name: 'PersistenceError', code: 'DUPLICATE' });
    expect(JSON.stringify(error)).not.toContain('24000000');
    expect((error as Error).message).not.toContain('Acme');
    execute.mockRejectedValue({ code: 'QUERY_TIMED_OUT', message: 'slow' });
    await expect(createForgeSqlExecutor().query('SELECT 1', [])).rejects.toMatchObject({
      code: 'UNAVAILABLE',
    });
  });
});

describe('createForgeJiraIdentity', () => {
  it('asks Jira about the encoded account id as the invoking user', async () => {
    requestJira.mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve([{ name: 'g' }]),
    });
    const body = await createForgeJiraIdentity().userGroups('712020:abc/../x');
    expect(body).toEqual([{ name: 'g' }]);
    expect(requestJira).toHaveBeenCalledWith(
      '/rest/api/3/user/groups?accountId=712020%3Aabc%2F..%2Fx',
    );
  });

  it('reads the administer permission and throws on any non-2xx without echoing the body', async () => {
    requestJira.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ permissions: {} }),
    });
    expect(await createForgeJiraIdentity().adminPermission()).toEqual({ permissions: {} });
    expect(requestJira).toHaveBeenCalledWith('/rest/api/3/mypermissions?permissions=ADMINISTER');
    requestJira.mockResolvedValueOnce({
      ok: false,
      status: 403,
      json: () => Promise.resolve({ secret: 'x' }),
    });
    const err: unknown = await createForgeJiraIdentity()
      .adminPermission()
      .catch((e: unknown) => e);
    expect((err as Error).message).toContain('403');
    expect((err as Error).message).not.toContain('secret');
  });
});

describe('not-connected adapters never pretend', () => {
  const now = () => instant('2026-12-12T12:00:00.000Z');
  const link = {
    commitmentId: 'c',
    issueId: '1',
    issueKey: 'A-1',
    role: 'PRIMARY' as const,
    createdAt: now(),
    createdBy: 'u',
    removedAt: null,
    removedBy: null,
  };

  it('facts: no links is truthfully empty; links are UNAVAILABLE, never invented', async () => {
    const facts = createNotConnectedFacts(now);
    expect(await facts.read([])).toMatchObject({ outcome: 'AVAILABLE', issues: [] });
    expect(await facts.read([link])).toMatchObject({
      outcome: 'UNAVAILABLE',
      reason: 'FETCH_FAILED',
    });
  });

  it('issues, notifier, property writer, gateway and queue report the gap', async () => {
    expect(await notConnectedIssues.resolve('u', 'A-1')).toEqual({
      ok: false,
      reason: 'FETCH_FAILED',
    });
    expect(
      await notConnectedNotifier.notifyOwner({
        notificationKey: 'kept-x',
        kind: 'WORSENED',
        customerName: 'c',
        reference: 'K-1',
        commitmentId: 'c',
        ownerAccountId: 'o',
        issueKey: null,
        title: 't',
        fromStatus: 'ON_TRACK',
        toStatus: 'AT_RISK',
        explanation: 'e',
        nextAction: 'n',
        forecastDate: null,
        dueDate: '2027-01-01' as never,
      }),
    ).toEqual({ delivered: false, reason: 'NOT_CONNECTED' });
    await expect(notConnectedPropertyWriter.write('1', null)).rejects.toBeInstanceOf(
      NotConnectedError,
    );
    await expect(notConnectedQueue.enqueue('c', 'r')).rejects.toThrow('not connected');
  });
});

describe('createLogger', () => {
  it('drops sensitive keys even if a caller passes them, and writes one JSON line', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    createLogger().error('x.failed', {
      commitmentId: 'c1',
      arr: 24_000_000,
      ownerEmail: 'a@b.c',
      title: 'Secret',
      token: 't',
      accountId: '5be24ad8b1653240376955d2',
      ownerAccountId: '5be24ba3f91c106033269289',
      code: 'E',
    });
    const line = String(spy.mock.calls[0]?.[0]);
    expect(JSON.parse(line)).toEqual({
      level: 'error',
      event: 'x.failed',
      commitmentId: 'c1',
      code: 'E',
    });
    expect(line).not.toContain('24000000');
    // Account ids are personal data (ADR 0024): never logged, whatever the key is called.
    expect(line).not.toContain('5be24');
  });
});
