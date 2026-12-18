import Resolver from '@forge/resolver';

import { API_FUNCTIONS, handleApiRequest } from '../application/api';
import type { ModuleKind } from '../application/api';
import { createDeps } from './deps';

/**
 * UI resolver. Deliberately thin: it takes the platform-verified identity from the invocation
 * context (never from the payload), builds the dependencies and delegates to the application API.
 */
const resolver = new Resolver();

for (const name of API_FUNCTIONS) {
  resolver.define(name, async ({ payload, context }) => {
    const accountId = typeof context['accountId'] === 'string' ? context['accountId'] : null;
    const deps = await createDeps({ invokerAccountId: accountId });
    const module = moduleFrom(context);
    if (module === null) {
      // Only the module type is logged (a short identifier), so a platform change is diagnosable.
      deps.logger.warn('resolver.unknown_module', { fn: name, type: extensionTypeOf(context) });
    }
    return handleApiRequest(
      deps,
      { accountId, module },
      name,
      payload,
      hostIssueFrom(context),
      portalRequestFrom(context),
    );
  });
}

/**
 * Which Kept module invoked the resolver, from the platform-supplied `context.extension.type`
 * (never the payload). Anything not recognised is `null` and the API refuses it.
 */
export function moduleFrom(context: unknown): ModuleKind | null {
  const extension = (context as { extension?: unknown } | null)?.extension;
  if (typeof extension !== 'object' || extension === null) return null;
  switch ((extension as { type?: unknown }).type) {
    case 'jira:globalPage':
      return 'GLOBAL_PAGE';
    case 'jira:issueContext':
      return 'ISSUE_PANEL';
    case 'jiraServiceManagement:portalRequestDetail':
      return 'PORTAL';
    default:
      return null;
  }
}

/** The raw extension type, only if it looks like a module identifier; for diagnostics. */
export function extensionTypeOf(context: unknown): string {
  const extension = (context as { extension?: unknown } | null)?.extension;
  const type =
    typeof extension === 'object' && extension !== null
      ? (extension as { type?: unknown }).type
      : undefined;
  return typeof type === 'string' && /^[A-Za-z:]{1,64}$/.test(type) ? type : 'none';
}

/**
 * The host issue of the Jira issue-context panel. It is read from the platform-supplied invocation
 * context (`context.extension`), never from the payload, and only when the invoking module really
 * is `jira:issueContext`. Anything else yields `null`, which the API answers as "not in an issue".
 */
export function hostIssueFrom(context: unknown): { issueId: string; issueKey: string } | null {
  const extension = (context as { extension?: unknown } | null)?.extension;
  if (typeof extension !== 'object' || extension === null) return null;
  const { type, issue } = extension as { type?: unknown; issue?: unknown };
  if (type !== 'jira:issueContext' || typeof issue !== 'object' || issue === null) return null;
  const { id, key } = issue as { id?: unknown; key?: unknown };
  const issueId = typeof id === 'number' ? String(id) : id;
  return typeof issueId === 'string' && typeof key === 'string' ? { issueId, issueKey: key } : null;
}

/**
 * The JSM request the portal module is rendered on, from the platform context, only for the
 * jiraServiceManagement:portalRequestDetail module. Documented fields: `request.key`,
 * `request.typeId`, `portal.id`. Resolver-side shape is NOT verified live; fails closed.
 */
export function portalRequestFrom(context: unknown): string | null {
  const extension = (context as { extension?: unknown } | null)?.extension;
  if (typeof extension !== 'object' || extension === null) return null;
  const { type, request } = extension as { type?: unknown; request?: unknown };
  if (type !== 'jiraServiceManagement:portalRequestDetail') return null;
  const key =
    typeof request === 'object' && request !== null ? (request as { key?: unknown }).key : null;
  return typeof key === 'string' ? key : null;
}

export const handler = resolver.getDefinitions();
