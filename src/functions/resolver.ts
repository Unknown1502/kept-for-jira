import Resolver from '@forge/resolver';

import { API_FUNCTIONS, handleApiRequest } from '../application/api';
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
    return handleApiRequest(deps, { accountId }, name, payload, hostIssueFrom(context));
  });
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

export const handler = resolver.getDefinitions();
