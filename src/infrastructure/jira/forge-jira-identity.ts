import { asUser, route } from '@forge/api';

import type { JiraIdentityApi } from './jira-authorizer';

async function getJson(response: {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}): Promise<unknown> {
  // The status is deliberately the only detail kept: a body can echo the account id.
  if (!response.ok)
    throw new Error(`Jira identity lookup failed with status ${String(response.status)}`);
  return response.json();
}

/**
 * Forge-bound implementation. It runs as the invoking user (`asUser`), so Jira answers about the
 * person actually using the app. Scopes: read:jira-user (groups), read:jira-work (mypermissions).
 * NOT verified against a live site — see docs/ATLASSIAN_VERIFICATION.md.
 */
export function createForgeJiraIdentity(): JiraIdentityApi {
  return {
    async userGroups(accountId) {
      return getJson(
        await asUser().requestJira(route`/rest/api/3/user/groups?accountId=${accountId}`),
      );
    },
    async adminPermission() {
      return getJson(
        await asUser().requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`),
      );
    },
  };
}
