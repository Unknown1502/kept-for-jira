/**
 * The only seam between Kept's Jira adapters and the Forge runtime. It is deliberately tiny: five
 * operations, each a fixed REST route, so every Jira call the app can make is visible in one place
 * and the adapters above it are testable without `@forge/api`.
 *
 * Endpoints and scopes were read from Atlassian's published OpenAPI document (2026-12-12):
 * GET issue / POST search/jql / GET version / GET project versions need `read:jira-work`; PUT/DELETE issue property need
 * `write:jira-work`. Behaviour on a live site is NOT verified.
 */
export type JiraActor = 'app' | 'user';

export interface JiraResponse {
  readonly status: number;
  /** Parsed JSON for a 2xx response, otherwise null: error bodies can echo data and are dropped. */
  readonly body: unknown;
  readonly retryAfterSeconds: number | null;
}

export interface SearchRequest {
  readonly jql: string;
  readonly fields: readonly string[];
  readonly maxResults: number;
  readonly nextPageToken?: string;
}

export interface ProjectSearchRequest {
  readonly query: string;
  readonly startAt: number;
  readonly maxResults: number;
}

export interface JiraGateway {
  /** Projects the actor may browse (`GET /rest/api/3/project/search`, scope `read:jira-work`). */
  searchProjects(actor: JiraActor, request: ProjectSearchRequest): Promise<JiraResponse>;
  getIssue(
    actor: JiraActor,
    issueIdOrKey: string,
    fields: readonly string[],
  ): Promise<JiraResponse>;
  searchIssues(actor: JiraActor, request: SearchRequest): Promise<JiraResponse>;
  getVersion(actor: JiraActor, versionId: string): Promise<JiraResponse>;
  /** Versions of one project (`GET /rest/api/3/project/{key}/versions`, scope `read:jira-work`). */
  listProjectVersions(actor: JiraActor, projectKey: string): Promise<JiraResponse>;
  /** Always the app identity: the derived index is maintained by Kept, not by a user. */
  putIssueProperty(
    issueIdOrKey: string,
    propertyKey: string,
    value: unknown,
  ): Promise<JiraResponse>;
  deleteIssueProperty(issueIdOrKey: string, propertyKey: string): Promise<JiraResponse>;
  /** Posts an owner notification as the app. `body` is an Atlassian Document Format document. */
  addComment(issueIdOrKey: string, body: unknown): Promise<JiraResponse>;
  /** Oldest-first page of comments (`GET .../comment`, `startAt`/`maxResults`), used to reconcile. */
  listComments(issueIdOrKey: string, startAt: number, maxResults: number): Promise<JiraResponse>;
}

export type FailureKind = 'NOT_FOUND' | 'PERMISSION_DENIED' | 'RATE_LIMITED' | 'FETCH_FAILED';

/** Maps a non-success HTTP status to the one failure vocabulary the domain understands. */
export function failureOf(status: number): FailureKind {
  if (status === 404) return 'NOT_FOUND';
  if (status === 401 || status === 403) return 'PERMISSION_DENIED';
  if (status === 429) return 'RATE_LIMITED';
  return 'FETCH_FAILED';
}

export type Sleep = (ms: number) => Promise<void>;

const MAX_RETRIES = 2;
const MAX_WAIT_SECONDS = 5;

/**
 * Retries only throttling/availability answers (429, 503), honouring a Retry-After of at most five
 * seconds; anything else is returned untouched. Bounded, so an invocation can never stall on Jira.
 */
export async function withRetry(
  call: () => Promise<JiraResponse>,
  sleep: Sleep,
): Promise<JiraResponse> {
  let response = await call();
  for (let attempt = 0; attempt < MAX_RETRIES; attempt += 1) {
    if (response.status !== 429 && response.status !== 503) return response;
    const wait = Math.min(response.retryAfterSeconds ?? attempt + 1, MAX_WAIT_SECONDS);
    await sleep(wait * 1000);
    response = await call();
  }
  return response;
}

export const realSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
