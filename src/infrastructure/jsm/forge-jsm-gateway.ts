import { asApp, asUser, route } from '@forge/api';

import type { JiraActor, JiraResponse } from '../jira/jira-gateway';
import type { JsmGateway } from './jsm-gateway';

interface RawResponse {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}

async function toResponse(raw: RawResponse): Promise<JiraResponse> {
  const header = raw.headers.get('retry-after');
  const seconds = header === null ? NaN : Number(header);
  const retryAfterSeconds = Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
  let body: unknown = null;
  if (raw.status >= 200 && raw.status < 300 && raw.status !== 204) {
    try {
      body = await raw.json();
    } catch {
      body = null;
    }
  }
  return { status: raw.status, body, retryAfterSeconds };
}

const JSON_HEADERS = { 'Content-Type': 'application/json', Accept: 'application/json' };

function client(actor: JiraActor): ReturnType<typeof asApp> {
  return actor === 'app' ? asApp() : asUser();
}

function page(start: number, limit: number): URLSearchParams {
  return new URLSearchParams({
    start: String(Math.max(0, Math.trunc(start))),
    limit: String(Math.min(Math.max(Math.trunc(limit), 1), 50)),
  });
}

/**
 * Forge-bound JSM gateway. Every path goes through the `route` tag (it refuses `..`, `/`, `?` and
 * `#` inside a path parameter), so a hostile id can never rewrite the request. NOT verified live.
 */
export function createForgeJsmGateway(): JsmGateway {
  return {
    async listServiceDesks(actor, start, limit) {
      const query = page(start, limit);
      return toResponse(
        await client(actor).requestJira(route`/rest/servicedeskapi/servicedesk?${query}`, {
          headers: { Accept: 'application/json' },
        }),
      );
    },
    async listRequestTypes(actor, serviceDeskId, start, limit) {
      const query = page(start, limit);
      return toResponse(
        await client(actor).requestJira(
          route`/rest/servicedeskapi/servicedesk/${serviceDeskId}/requesttype?${query}`,
          { headers: { Accept: 'application/json' } },
        ),
      );
    },
    async createRequest(body) {
      return toResponse(
        await asApp().requestJira(route`/rest/servicedeskapi/request`, {
          method: 'POST',
          headers: JSON_HEADERS,
          body: JSON.stringify({
            serviceDeskId: body.serviceDeskId,
            requestTypeId: body.requestTypeId,
            requestFieldValues: { summary: body.summary, description: body.description },
            raiseOnBehalfOf: body.raiseOnBehalfOf,
          }),
        }),
      );
    },
    async findRequests(serviceDeskId, searchTerm, limit) {
      const query = new URLSearchParams({
        serviceDeskId,
        searchTerm,
        requestOwnership: 'ALL_REQUESTS',
        limit: String(Math.min(Math.max(Math.trunc(limit), 1), 50)),
      });
      return toResponse(
        await asApp().requestJira(route`/rest/servicedeskapi/request?${query}`, {
          headers: { Accept: 'application/json' },
        }),
      );
    },
  };
}
