/**
 * The Forge-bound gateway against a mocked `asApp`/`asUser`, with the REAL `route` tag (so the
 * path-safety rules are the platform's own). Proves which identity and which route each operation
 * uses, not that a live Jira accepts them.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const appRequest = vi.fn();
const userRequest = vi.fn();
vi.mock('@forge/api', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return {
    ...real,
    asApp: () => ({ requestJira: appRequest }),
    asUser: () => ({ requestJira: userRequest }),
  };
});

import { createForgeJiraGateway } from '../../../../src/infrastructure/jira/forge-jira-gateway';

const reply = (status: number, body: unknown = {}, headers: Record<string, string> = {}) => ({
  status,
  headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
  json: () => Promise.resolve(body),
});

beforeEach(() => {
  appRequest.mockReset();
  userRequest.mockReset();
});

describe('forge jira gateway', () => {
  it('reads issues as the requested identity with an encoded fields query', async () => {
    appRequest.mockResolvedValue(reply(200, { id: '1' }));
    const r = await createForgeJiraGateway().getIssue('app', '10001', ['status', 'fixVersions']);
    expect(r).toEqual({ status: 200, body: { id: '1' }, retryAfterSeconds: null });
    expect((appRequest.mock.calls[0]?.[0] as { value: string }).value).toBe(
      '/rest/api/3/issue/10001?fields=status%2CfixVersions',
    );
    expect(userRequest).not.toHaveBeenCalled();

    userRequest.mockResolvedValue(reply(200, {}));
    await createForgeJiraGateway().getIssue('user', 'PLAT-12', ['summary']);
    expect(userRequest).toHaveBeenCalledTimes(1);
  });

  it('refuses a path-manipulating key before any request is made', async () => {
    const gateway = createForgeJiraGateway();
    await expect(gateway.getIssue('app', '../../myself', ['summary'])).rejects.toThrow(
      /path manipulation/,
    );
    await expect(gateway.getIssue('app', 'PLAT-1?expand=names', ['summary'])).rejects.toThrow();
    expect(appRequest).not.toHaveBeenCalled();
  });

  it('searches with POST and a JSON body, adding the page token only when given', async () => {
    userRequest.mockResolvedValue(reply(200, { issues: [] }));
    const g = createForgeJiraGateway();
    await g.searchIssues('user', { jql: 'key = "A-1"', fields: ['summary'], maxResults: 10 });
    await g.searchIssues('user', { jql: 'x', fields: [], maxResults: 5, nextPageToken: 't' });
    const [first, second] = userRequest.mock.calls.map(
      (c) => c[1] as { method: string; body: string },
    );
    expect(first?.method).toBe('POST');
    expect(JSON.parse(first?.body ?? '{}')).toEqual({
      jql: 'key = "A-1"',
      fields: ['summary'],
      maxResults: 10,
    });
    expect(JSON.parse(second?.body ?? '{}')).toMatchObject({ nextPageToken: 't' });
  });

  it('writes and clears the property only as the app, on the property route', async () => {
    appRequest.mockResolvedValue(reply(204));
    const g = createForgeJiraGateway();
    await g.putIssueProperty('10001', 'kept-commitments', { active: 1 });
    await g.deleteIssueProperty('10001', 'kept-commitments');
    expect(userRequest).not.toHaveBeenCalled();
    const [put, del] = appRequest.mock.calls as [
      [{ value: string }, { method: string; body?: string }],
      [{ value: string }, { method: string }],
    ];
    expect(put[0].value).toBe('/rest/api/3/issue/10001/properties/kept-commitments');
    expect(put[1]).toMatchObject({ method: 'PUT', body: '{"active":1}' });
    expect(del[1].method).toBe('DELETE');
  });

  it('posts a comment as the app and marks it internal, so a portal customer never sees it (service desk)', async () => {
    appRequest.mockResolvedValue(reply(201, { id: '9000' }));
    const adf = { type: 'doc', version: 1, content: [] };
    await createForgeJiraGateway().addComment('PLAT-12', adf);
    expect(userRequest).not.toHaveBeenCalled();
    const [route, init] = appRequest.mock.calls[0] as [
      { value: string },
      { method: string; body: string },
    ];
    expect(route.value).toBe('/rest/api/3/issue/PLAT-12/comment');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({
      body: adf,
      properties: [{ key: 'sd.public.comment', value: { internal: true } }],
    });
  });

  it('reads Retry-After, drops error bodies and tolerates an unreadable success body', async () => {
    appRequest.mockResolvedValueOnce(reply(429, { echo: 'secret' }, { 'retry-after': '7' }));
    const r = await createForgeJiraGateway().getVersion('app', '5');
    expect(r).toEqual({ status: 429, body: null, retryAfterSeconds: 7 });

    appRequest.mockResolvedValueOnce({
      ...reply(200),
      json: () => Promise.reject(new Error('bad json')),
    });
    expect((await createForgeJiraGateway().getVersion('app', '5')).body).toBeNull();

    appRequest.mockResolvedValueOnce(reply(503, {}, { 'retry-after': 'soon' }));
    expect((await createForgeJiraGateway().getVersion('app', '5')).retryAfterSeconds).toBeNull();
  });
});
