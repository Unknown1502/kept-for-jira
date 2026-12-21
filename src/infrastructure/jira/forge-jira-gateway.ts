import { asApp, asUser, route } from '@forge/api';

import type { JiraActor, JiraGateway, JiraResponse } from './jira-gateway';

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

/**
 * Forge-bound gateway. Every path goes through the `route` tag, which refuses `..`, `/`, `?` and `#`
 * inside a path parameter and encodes query values, so a hostile key can never rewrite the request.
 * Scopes: read:jira-work, write:jira-work (issue property). NOT verified against a live site.
 */
export function createForgeJiraGateway(): JiraGateway {
  return {
    async getIssue(actor, issueIdOrKey, fields) {
      const query = new URLSearchParams({ fields: fields.join(',') });
      return toResponse(
        await client(actor).requestJira(route`/rest/api/3/issue/${issueIdOrKey}?${query}`),
      );
    },
    async searchIssues(actor, request) {
      return toResponse(
        await client(actor).requestJira(route`/rest/api/3/search/jql`, {
          method: 'POST',
          headers: JSON_HEADERS,
          body: JSON.stringify({
            jql: request.jql,
            fields: request.fields,
            maxResults: request.maxResults,
            ...(request.nextPageToken === undefined
              ? {}
              : { nextPageToken: request.nextPageToken }),
          }),
        }),
      );
    },
    async searchProjects(actor, request) {
      const query = new URLSearchParams({
        query: request.query,
        startAt: String(Math.max(0, Math.trunc(request.startAt))),
        maxResults: String(Math.min(Math.max(Math.trunc(request.maxResults), 1), 50)),
        orderBy: 'name',
      });
      return toResponse(
        await client(actor).requestJira(route`/rest/api/3/project/search?${query}`),
      );
    },
    async getVersion(actor, versionId) {
      return toResponse(await client(actor).requestJira(route`/rest/api/3/version/${versionId}`));
    },
    async listProjectVersions(actor, projectKey) {
      return toResponse(
        await client(actor).requestJira(route`/rest/api/3/project/${projectKey}/versions`),
      );
    },
    async putIssueProperty(issueIdOrKey, propertyKey, value) {
      return toResponse(
        await asApp().requestJira(
          route`/rest/api/3/issue/${issueIdOrKey}/properties/${propertyKey}`,
          { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(value) },
        ),
      );
    },
    async addComment(issueIdOrKey, body) {
      return toResponse(
        await asApp().requestJira(route`/rest/api/3/issue/${issueIdOrKey}/comment`, {
          method: 'POST',
          headers: JSON_HEADERS,
          // Internal on a Jira Service Management request, so a portal customer never sees it. The
          // property has no effect on other projects.
          body: JSON.stringify({
            body,
            properties: [{ key: 'sd.public.comment', value: { internal: true } }],
          }),
        }),
      );
    },
    async listComments(issueIdOrKey, startAt, maxResults) {
      const query = new URLSearchParams({
        startAt: String(Math.max(0, Math.trunc(startAt))),
        maxResults: String(Math.min(Math.max(Math.trunc(maxResults), 1), 100)),
      });
      return toResponse(
        await asApp().requestJira(route`/rest/api/3/issue/${issueIdOrKey}/comment?${query}`),
      );
    },
    async deleteIssueProperty(issueIdOrKey, propertyKey) {
      return toResponse(
        await asApp().requestJira(
          route`/rest/api/3/issue/${issueIdOrKey}/properties/${propertyKey}`,
          { method: 'DELETE' },
        ),
      );
    },
  };
}
