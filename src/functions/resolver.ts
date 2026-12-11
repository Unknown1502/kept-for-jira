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
    return handleApiRequest(deps, { accountId }, name, payload);
  });
}

export const handler = resolver.getDefinitions();
