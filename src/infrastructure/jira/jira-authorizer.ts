import type { Authorizer, Logger, SettingsRepository } from '../../application/ports';

/** Raw Jira answers the authorizer interprets. Implementations throw on any non-2xx response. */
export interface JiraIdentityApi {
  /** `GET /rest/api/3/user/groups?accountId=` body for the invoking user. */
  userGroups(accountId: string): Promise<unknown>;
  /** `GET /rest/api/3/mypermissions?permissions=ADMINISTER` body for the invoking user. */
  adminPermission(): Promise<unknown>;
}

export const EDITOR_GROUP_SETTING = 'editor_group';

interface GroupLike {
  readonly name?: unknown;
  readonly groupId?: unknown;
}

function asGroups(body: unknown): readonly GroupLike[] {
  if (!Array.isArray(body)) throw new Error('Unexpected group list shape.');
  return body.filter((g): g is GroupLike => typeof g === 'object' && g !== null);
}

const same = (a: unknown, b: string): boolean =>
  typeof a === 'string' && a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Authorization from Jira itself, never from the client:
 *  - editors are the members of the group an administrator configured in settings;
 *  - an unset group means nobody is an editor (fail closed, bootstrap through an admin);
 *  - an answer is only given for the invoking user — asking about anyone else returns false;
 *  - any lookup failure throws, and `application/support.isEditor` turns that into "not an editor".
 * Results are memoised for the lifetime of this instance (one invocation), so a request that checks
 * several times calls Jira once.
 */
export function createJiraAuthorizer(options: {
  readonly invokerAccountId: string;
  readonly settings: SettingsRepository;
  readonly jira: JiraIdentityApi;
  readonly logger: Logger;
}): Authorizer {
  const { invokerAccountId, settings, jira, logger } = options;
  let editor: Promise<boolean> | null = null;
  let admin: Promise<boolean> | null = null;

  return {
    isEditor(accountId) {
      if (accountId !== invokerAccountId) return Promise.resolve(false);
      editor ??= (async () => {
        const configured = await settings.get(EDITOR_GROUP_SETTING);
        if (configured === null || configured.trim() === '') {
          logger.warn('authz.editor_group_unset', {});
          return false;
        }
        const groups = asGroups(await jira.userGroups(accountId));
        return groups.some((g) => same(g.name, configured) || same(g.groupId, configured));
      })();
      return editor;
    },
    isJiraAdmin(accountId) {
      if (accountId !== invokerAccountId) return Promise.resolve(false);
      admin ??= (async () => {
        const body = await jira.adminPermission();
        const permissions =
          typeof body === 'object' && body !== null
            ? (body as { permissions?: Record<string, { havePermission?: unknown } | undefined> })
                .permissions
            : undefined;
        return permissions?.['ADMINISTER']?.havePermission === true;
      })();
      return admin;
    },
  };
}
