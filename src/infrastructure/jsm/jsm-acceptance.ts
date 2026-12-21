import type { GatewayReason } from '../../application/acceptance-config';
import {
  CONTACT_ACCOUNT_RE,
  contactSettingKey,
  JSM_ID_RE,
  JSM_REQUEST_TYPE_KEY,
  JSM_SERVICE_DESK_KEY,
} from '../../application/acceptance-config';
import type {
  AcceptanceGateway,
  CreateOutcome,
  Logger,
  LookupOutcome,
  ReadRequestOutcome,
  RequestCandidate,
  SettingsRepository,
} from '../../application/ports';
import {
  buildMarkerJql,
  isRequestMarker,
  summarySuffix,
} from '../../domain/commitments/acceptance-marker';
import { parseInstant } from '../../domain/shared/dates';
import { asRecord, withRetry } from '../jira/jira-gateway';
import type { JiraGateway, JiraResponse, Sleep } from '../jira/jira-gateway';
import type { JsmGateway } from './jsm-gateway';

const MAX_SUMMARY = 240;
const SUMMARY_LEAD = 'Please confirm delivery: ';
const REQUEST_DESCRIPTION =
  'Your vendor has marked this commitment as delivered. Open this request, then confirm the delivery or report what is missing.';

/** JSM answers that mean "refused before anything was created" (ADR 0023, D7). Nothing else does. */
const REFUSED_STATUSES: ReadonlySet<number> = new Set([400, 401, 403, 404, 422, 429]);
/** Re-sends after HTTP 429 only: the rate limiter rejects a request before it is processed. */
const MAX_RATE_LIMIT_RESENDS = 2;
const MAX_RATE_LIMIT_WAIT_SECONDS = 5;

const REQUEST_KEY_RE = /^[A-Z][A-Z0-9_]{1,19}-[1-9][0-9]{0,8}$/;
const REQUEST_ID_RE = /^[1-9][0-9]{0,19}$/;
const CANDIDATE_FIELDS = ['summary', 'reporter', 'creator', 'created'] as const;
const LOOKUP_PAGE = 10;

/**
 * Raises, finds and reads the delivery-confirmation request in JSM for the mapped portal customer.
 *
 * `dispatch` is the ONLY place a request is created and it sends the create once. It takes a
 * `DispatchTicket`, which only the repository's fence can mint, and it never retries: the single
 * exception is a bounded wait-and-resend after HTTP 429, which the rate limiter returns before the
 * request is processed. Every other answer is classified by an allow-list and an ambiguous one
 * (409, 5xx, timeout, network error, unreadable body) is reported as UNKNOWN, never as a failure the
 * caller may retry. Finding an earlier request is `lookup`'s job (a JQL search on the marker) and the
 * application, not this adapter, decides what a match means.
 *
 * What the customer can read in the request is an allow-list: the promise title, the marker and a
 * fixed sentence. No ARR, forecast, consequence, owner or Jira key is ever put in the request. No
 * response body is ever logged: only closed classes and HTTP statuses.
 */
export function createJsmAcceptanceGateway(options: {
  readonly jsm: JsmGateway;
  readonly jira: JiraGateway;
  readonly settings: SettingsRepository;
  readonly sleep: Sleep;
  readonly logger: Logger;
}): AcceptanceGateway {
  const { jsm, jira, settings, sleep, logger } = options;

  async function readSetup(customerKey: string): Promise<Setup> {
    const [serviceDeskId, requestTypeId, contact] = await Promise.all([
      settings.get(JSM_SERVICE_DESK_KEY),
      settings.get(JSM_REQUEST_TYPE_KEY),
      settings.get(contactSettingKey(customerKey)),
    ]);
    if (serviceDeskId === null || !JSM_ID_RE.test(serviceDeskId)) {
      return { ok: false, missing: 'SERVICE_DESK' };
    }
    if (requestTypeId === null || !JSM_ID_RE.test(requestTypeId)) {
      return { ok: false, missing: 'REQUEST_TYPE' };
    }
    if (contact === null || !CONTACT_ACCOUNT_RE.test(contact)) {
      return { ok: false, missing: 'CUSTOMER_CONTACT' };
    }
    return { ok: true, serviceDeskId, requestTypeId, contact };
  }

  return {
    async preflight(input) {
      const setup = await readSetup(input.customerKey);
      return setup.ok ? { ok: true } : { ok: false, missing: setup.missing };
    },

    async dispatch(ticket, input): Promise<CreateOutcome> {
      // Everything below that returns REFUSED with status 0 happened BEFORE any request left: the
      // fence is recorded but nothing was sent, so the outcome is certain.
      if (!isRequestMarker(ticket.marker) || ticket.marker !== input.marker) {
        return { kind: 'REFUSED', status: 0, code: 'BAD_MARKER' };
      }
      let setup: Setup;
      try {
        setup = await readSetup(input.customerKey);
      } catch {
        return { kind: 'REFUSED', status: 0, code: 'SETTINGS_UNREADABLE' };
      }
      if (!setup.ok) {
        return { kind: 'REFUSED', status: 0, code: `NOT_CONFIGURED_${setup.missing}` };
      }

      const suffix = summarySuffix(ticket.marker, input.deliveryCycle);
      const title = input.title.replace(/\s+/g, ' ').trim();
      const room = Math.max(MAX_SUMMARY - suffix.length - SUMMARY_LEAD.length, 0);
      const summary = `${SUMMARY_LEAD}${title.slice(0, room).trimEnd()}${suffix}`;

      const send = (): Promise<JiraResponse> =>
        jsm.createRequest({
          serviceDeskId: setup.serviceDeskId,
          requestTypeId: setup.requestTypeId,
          summary,
          description: REQUEST_DESCRIPTION,
          raiseOnBehalfOf: setup.contact,
        });

      let response: JiraResponse;
      try {
        response = await send();
        for (let n = 0; n < MAX_RATE_LIMIT_RESENDS && response.status === 429; n += 1) {
          const wait = Math.min(response.retryAfterSeconds ?? n + 1, MAX_RATE_LIMIT_WAIT_SECONDS);
          await sleep(wait * 1000);
          response = await send();
        }
      } catch {
        // The connection may have died after JSM processed the request: that is not a failure to retry.
        logger.warn('acceptance.dispatch_network_error', { commitmentId: input.commitmentId });
        return { kind: 'UNKNOWN', code: 'NETWORK' };
      }

      if (response.status === 200 || response.status === 201) {
        const made = requestOf(asRecord(response.body), setup.contact);
        return made === null ? { kind: 'UNKNOWN', code: 'NO_KEY' } : { kind: 'CREATED', ...made };
      }
      if (REFUSED_STATUSES.has(response.status)) {
        logger.warn('acceptance.dispatch_refused', {
          commitmentId: input.commitmentId,
          httpStatus: response.status,
          reason: refusalReason(response.body),
        });
        return {
          kind: 'REFUSED',
          status: response.status,
          code: `HTTP_${String(response.status)}`,
        };
      }
      return { kind: 'UNKNOWN', code: `HTTP_${String(response.status)}` };
    },

    async lookup(input): Promise<LookupOutcome> {
      const jql = buildMarkerJql(input.marker, input.deliveryCycle);
      if (!jql.ok) return { kind: 'FAILED', code: 'BAD_MARKER' };
      let response: JiraResponse;
      try {
        response = await withRetry(
          () =>
            jira.searchIssues('app', {
              jql: jql.value,
              fields: CANDIDATE_FIELDS,
              maxResults: LOOKUP_PAGE,
            }),
          sleep,
        );
      } catch {
        return { kind: 'FAILED', code: 'NETWORK' };
      }
      if (response.status < 200 || response.status >= 300) {
        return { kind: 'FAILED', code: `HTTP_${String(response.status)}` };
      }
      const issues = asRecord(response.body)?.['issues'];
      if (!Array.isArray(issues)) return { kind: 'FAILED', code: 'MALFORMED' };
      const candidates: RequestCandidate[] = [];
      for (const issue of issues) {
        // An entry that cannot be read could be the very request we look for: fail closed.
        const candidate = candidateOf(asRecord(issue));
        if (candidate === null) return { kind: 'FAILED', code: 'MALFORMED' };
        candidates.push(candidate);
      }
      return { kind: 'FOUND', candidates };
    },

    async readRequest(requestKey): Promise<ReadRequestOutcome> {
      if (!REQUEST_KEY_RE.test(requestKey)) return { kind: 'NOT_FOUND' };
      let response: JiraResponse;
      try {
        response = await withRetry(() => jira.getIssue('app', requestKey, CANDIDATE_FIELDS), sleep);
      } catch {
        return { kind: 'FAILED', code: 'NETWORK' };
      }
      if (response.status === 404) return { kind: 'NOT_FOUND' };
      if (response.status < 200 || response.status >= 300) {
        return { kind: 'FAILED', code: `HTTP_${String(response.status)}` };
      }
      const candidate = candidateOf(asRecord(response.body));
      return candidate === null
        ? { kind: 'FAILED', code: 'MALFORMED' }
        : { kind: 'FOUND', candidate };
    },
  };
}

type Setup =
  | {
      readonly ok: true;
      readonly serviceDeskId: string;
      readonly requestTypeId: string;
      readonly contact: string;
    }
  | { readonly ok: false; readonly missing: 'SERVICE_DESK' | 'REQUEST_TYPE' | 'CUSTOMER_CONTACT' };

/** Maps a refusal body to a closed class. Only the class leaves this function, never the text. */
function refusalReason(body: unknown): GatewayReason | null {
  if (body === null || body === undefined) return null;
  const text = JSON.stringify(body).slice(0, 2000);
  if (/scope does not match/i.test(text)) return 'SCOPE_MISMATCH';
  // JSM refuses raiseOnBehalfOf when the contact holds no portal-customer role on the site.
  if (/need the customer role|permission\.requestor/i.test(text)) return 'CONTACT_NOT_CUSTOMER';
  if (/permission/i.test(text)) return 'NO_PERMISSION';
  return null;
}

/** The create response (`POST /request`): issue id and key, plus the reporter JSM resolved. */
function requestOf(
  record: Record<string, unknown> | null,
  fallbackAccount: string,
): { requestKey: string; requestId: string; reporterAccountId: string } | null {
  const key = record?.['issueKey'];
  const idRaw = record?.['issueId'];
  const id = typeof idRaw === 'number' ? String(idRaw) : idRaw;
  if (typeof key !== 'string' || !REQUEST_KEY_RE.test(key)) return null;
  if (typeof id !== 'string' || !REQUEST_ID_RE.test(id)) return null;
  const reporter = asRecord(record?.['reporter'])?.['accountId'];
  return {
    requestKey: key,
    requestId: id,
    reporterAccountId:
      typeof reporter === 'string' && CONTACT_ACCOUNT_RE.test(reporter)
        ? reporter
        : fallbackAccount,
  };
}

function accountOf(user: unknown): string | null {
  const id = asRecord(user)?.['accountId'];
  return typeof id === 'string' && CONTACT_ACCOUNT_RE.test(id) ? id : null;
}

/**
 * One Jira issue (search hit or `GET issue`) as a candidate. `null` when its identity or summary
 * cannot be read at all. Reporter, creator and created degrade to "unknown", which can only make the
 * application's strict predicate stricter, never looser.
 */
function candidateOf(issue: Record<string, unknown> | null): RequestCandidate | null {
  if (issue === null) return null;
  const key = issue['key'];
  const id = issue['id'];
  if (typeof key !== 'string' || !REQUEST_KEY_RE.test(key)) return null;
  if (typeof id !== 'string' || !REQUEST_ID_RE.test(id)) return null;
  const fields = asRecord(issue['fields']);
  const summary = fields?.['summary'];
  if (typeof summary !== 'string') return null;
  const created = fields?.['created'];
  const parsed = typeof created === 'string' ? parseInstant(created) : null;
  return {
    requestKey: key,
    requestId: id,
    summary,
    reporterAccountId: accountOf(fields?.['reporter']),
    creatorIsApp: asRecord(fields?.['creator'])?.['accountType'] === 'app',
    createdAt: parsed?.ok === true ? parsed.value : null,
  };
}
