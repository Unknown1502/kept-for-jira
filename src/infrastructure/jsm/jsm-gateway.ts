import type { JiraActor, JiraResponse } from '../jira/jira-gateway';

/**
 * The only seam between Kept's JSM adapters and the Forge runtime (REST `/rest/servicedeskapi`).
 * Scopes (Atlassian JSM Cloud REST reference, read 2026-12-17): listing service desks and request
 * types needs `read:servicedesk-request`; creating a customer request needs `write:servicedesk-request`.
 * Behaviour on a live site is NOT verified.
 */
export interface CreateRequestBody {
  readonly serviceDeskId: string;
  readonly requestTypeId: string;
  readonly summary: string;
  readonly description: string;
  /** Atlassian account id of the portal customer the request is raised for. */
  readonly raiseOnBehalfOf: string;
}

export interface JsmGateway {
  listServiceDesks(actor: JiraActor, start: number, limit: number): Promise<JiraResponse>;
  listRequestTypes(
    actor: JiraActor,
    serviceDeskId: string,
    start: number,
    limit: number,
  ): Promise<JiraResponse>;
  /**
   * Always the app identity. The ONE create: not idempotent, so callers must hold a dispatch ticket
   * (ADR 0023). There is deliberately no "find before create" call: JSM's search is an index, not a
   * lock, and Kept finds earlier requests by marker through Jira's JQL search instead.
   */
  createRequest(body: CreateRequestBody): Promise<JiraResponse>;
}
