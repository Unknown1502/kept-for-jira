import { describe, expect, it, vi } from 'vitest';

import { createJiraAuthorizer } from '../../../src/infrastructure/jira/jira-authorizer';
import type { JiraIdentityApi } from '../../../src/infrastructure/jira/jira-authorizer';
import { makeWorld } from '../../helpers/fakes';

function build(jira: Partial<JiraIdentityApi>, group: string | null = 'kept-editors') {
  const world = makeWorld();
  if (group !== null) world.settings.set('editor_group', group);
  const api: JiraIdentityApi = {
    userGroups: () => Promise.resolve([{ name: 'kept-editors' }]),
    adminPermission: () =>
      Promise.resolve({ permissions: { ADMINISTER: { havePermission: true } } }),
    ...jira,
  };
  return createJiraAuthorizer({
    invokerAccountId: 'me',
    settings: world.deps.settings,
    jira: api,
    logger: world.deps.logger,
  });
}

describe('createJiraAuthorizer', () => {
  it('memoises per invocation: Jira is asked once however often authorization is checked', async () => {
    const userGroups = vi.fn(() => Promise.resolve([{ name: 'kept-editors' }]));
    const authz = build({ userGroups });
    await Promise.all([authz.isEditor('me'), authz.isEditor('me'), authz.isEditor('me')]);
    expect(userGroups).toHaveBeenCalledTimes(1);
  });

  it('does not call Jira at all when no editor group is configured', async () => {
    const userGroups = vi.fn(() => Promise.resolve([{ name: 'kept-editors' }]));
    expect(await build({ userGroups }, null).isEditor('me')).toBe(false);
    expect(await build({ userGroups }, '  ').isEditor('me')).toBe(false);
    expect(userGroups).not.toHaveBeenCalled();
  });

  it('propagates lookup failures (callers turn them into "not an editor")', async () => {
    const authz = build({ userGroups: () => Promise.reject(new Error('503')) });
    await expect(authz.isEditor('me')).rejects.toThrow();
  });

  it('only a literal havePermission === true counts as admin', async () => {
    for (const body of [
      null,
      {},
      { permissions: {} },
      { permissions: { ADMINISTER: { havePermission: 'true' } } },
      'x',
    ]) {
      expect(await build({ adminPermission: () => Promise.resolve(body) }).isJiraAdmin('me')).toBe(
        false,
      );
    }
    expect(await build({}).isJiraAdmin('me')).toBe(true);
  });

  it('refuses to answer for anyone but the invoking user', async () => {
    const authz = build({});
    expect(await authz.isEditor('someone-else')).toBe(false);
    expect(await authz.isJiraAdmin('someone-else')).toBe(false);
  });
});
