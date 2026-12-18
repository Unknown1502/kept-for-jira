import type {
  JiraActor,
  JiraGateway,
  JiraResponse,
  SearchRequest,
} from '../../src/infrastructure/jira/jira-gateway';

export const ok = (body: unknown): JiraResponse => ({ status: 200, body, retryAfterSeconds: null });
export const status = (code: number, retryAfterSeconds: number | null = null): JiraResponse => ({
  status: code,
  body: null,
  retryAfterSeconds,
});

export interface Call {
  readonly op: string;
  readonly actor: JiraActor | 'app-only';
  readonly arg: string;
  readonly detail?: unknown;
}

type Responder<T> = JiraResponse | ((arg: T) => JiraResponse | Promise<JiraResponse>);

/** Scriptable gateway: answers by issue id/key, version id and JQL; records every call. */
export class FakeGateway implements JiraGateway {
  readonly calls: Call[] = [];
  readonly issues = new Map<string, Responder<string>>();
  readonly versions = new Map<string, Responder<string>>();
  readonly searches: ((req: SearchRequest) => JiraResponse | Promise<JiraResponse>)[] = [];
  readonly properties = new Map<string, unknown>();
  propertyResponse: Responder<string> | null = null;

  private async answer<T>(r: Responder<T> | undefined, arg: T): Promise<JiraResponse> {
    if (r === undefined) return status(404);
    return typeof r === 'function' ? r(arg) : r;
  }

  getIssue(actor: JiraActor, id: string, fields: readonly string[]): Promise<JiraResponse> {
    this.calls.push({ op: 'getIssue', actor, arg: id, detail: [...fields] });
    return this.answer(this.issues.get(id), id);
  }

  async searchIssues(actor: JiraActor, request: SearchRequest): Promise<JiraResponse> {
    this.calls.push({ op: 'search', actor, arg: request.jql, detail: request });
    const next = this.searches.shift();
    return next === undefined ? ok({ issues: [], isLast: true }) : next(request);
  }

  readonly projectSearches: ((q: string) => JiraResponse)[] = [];

  searchProjects(
    actor: JiraActor,
    request: { query: string; startAt: number; maxResults: number },
  ): Promise<JiraResponse> {
    this.calls.push({ op: 'searchProjects', actor, arg: request.query, detail: request });
    const next = this.projectSearches.shift();
    return Promise.resolve(next === undefined ? ok({ values: [] }) : next(request.query));
  }

  getVersion(actor: JiraActor, id: string): Promise<JiraResponse> {
    this.calls.push({ op: 'getVersion', actor, arg: id });
    return this.answer(this.versions.get(id), id);
  }

  readonly projectVersions = new Map<string, Responder<string>>();

  listProjectVersions(actor: JiraActor, projectKey: string): Promise<JiraResponse> {
    this.calls.push({ op: 'listProjectVersions', actor, arg: projectKey });
    return this.answer(this.projectVersions.get(projectKey), projectKey);
  }

  async putIssueProperty(id: string, key: string, value: unknown): Promise<JiraResponse> {
    this.calls.push({ op: 'putProperty', actor: 'app-only', arg: `${id}/${key}`, detail: value });
    if (this.propertyResponse !== null) return this.answer(this.propertyResponse, id);
    this.properties.set(`${id}/${key}`, value);
    return status(200);
  }

  readonly comments: { issue: string; body: unknown; id: string }[] = [];
  commentResponse: ((issue: string) => JiraResponse | Promise<JiraResponse>) | null = null;
  listResponse: ((issue: string) => JiraResponse | Promise<JiraResponse>) | null = null;

  async addComment(issue: string, body: unknown): Promise<JiraResponse> {
    this.calls.push({ op: 'addComment', actor: 'app-only', arg: issue, detail: body });
    if (this.commentResponse !== null) return this.commentResponse(issue);
    const id = String(9000 + this.comments.length);
    this.comments.push({ issue, body, id });
    return { status: 201, body: { id }, retryAfterSeconds: null };
  }

  async listComments(issue: string, startAt: number, maxResults: number): Promise<JiraResponse> {
    this.calls.push({
      op: 'listComments',
      actor: 'app-only',
      arg: issue,
      detail: { startAt, maxResults },
    });
    if (this.listResponse !== null) return this.listResponse(issue);
    const mine = this.comments.filter((c) => c.issue === issue);
    return ok({
      comments: mine.slice(startAt, startAt + maxResults).map((c) => ({ id: c.id, body: c.body })),
      total: mine.length,
      startAt,
      maxResults,
    });
  }

  async deleteIssueProperty(id: string, key: string): Promise<JiraResponse> {
    this.calls.push({ op: 'deleteProperty', actor: 'app-only', arg: `${id}/${key}` });
    if (this.propertyResponse !== null) return this.answer(this.propertyResponse, id);
    return this.properties.delete(`${id}/${key}`) ? status(204) : status(404);
  }
}

export function issueBody(
  over: {
    id?: string;
    key?: string;
    category?: string;
    project?: string;
    duedate?: unknown;
    resolutiondate?: unknown;
    fixVersions?: unknown;
  } = {},
): unknown {
  return {
    id: over.id ?? '10001',
    key: over.key ?? 'PLAT-12',
    fields: {
      status: { statusCategory: { key: over.category ?? 'indeterminate' } },
      project: { key: over.project ?? 'PLAT' },
      duedate: over.duedate ?? null,
      resolutiondate: over.resolutiondate ?? null,
      fixVersions: over.fixVersions ?? [],
    },
  };
}

export const versionBody = (id: string, name: string, released: boolean, releaseDate?: string) => ({
  id,
  name,
  released,
  ...(releaseDate === undefined ? {} : { releaseDate }),
});
