import { DomainError, forbidden, notFound } from '../domain/shared/domain-error';
import type { Result } from '../domain/shared/result';
import { PersistenceError } from './errors';
import { getAcceptanceSetup, listRequestTypes, listServiceDesks } from './acceptance-setup';
import { getAutomationStatus } from './automation-status';
import { getSetupStatus } from './setup-status';
import { getAuditHistory } from './audit-history';
import { markReadyForReacceptance } from './gap-hold';
import { resolveUnknownAcceptance, retryRefusedAcceptance } from './acceptance-reconcile';
import { getEvidenceQuality } from './evidence-quality';
import { getForecastDrift } from './forecast-drift';
import { exportLedgerCsv } from './ledger-export';
import { getDependencyImpact } from './dependency-impact';
import {
  approveDiscoveryCandidate,
  decideDiscoveryCandidate,
  getDiscoveryInbox,
} from './discovery';
import { getProofPack } from './proof-pack';
import { getProtectionCenter } from './protection-center';
import { listReleaseVersions, previewReleaseSlip } from './release-impact';
import {
  activateCommitment,
  createCommitment,
  getCommitment,
  linkIssue,
  listCommitments,
  listProjects,
  renegotiateCommitment,
  searchIssues,
  unlinkIssue,
  updateCommitment,
  waiveCommitment,
} from './ledger-service';
import { getIssueContext, simulateCommitmentSlip, simulateSlip } from './issue-context';
import type { HostIssue } from './issue-context';
import type { Caller, Deps } from './ports';
import { previewEvaluation, reevaluateCommitment } from './reevaluate';
import { getDisplaySettings, getSettings, updateSettings } from './settings-service';
import { isEditor } from './support';
import { commitImport, previewImport } from './csv-import';
import { getCommitmentView } from './presentation/commitment-view';
import { getLedgerView } from './presentation/ledger-view';
import { confirmDelivery, getPortalAcceptance, reportGap } from './presentation/portal-view';
import { getRiskQueue } from './presentation/risk-view';

/**
 * The single, transport-neutral entry point the UI resolver calls. It exists so that:
 *  - identity is a parameter the *platform* supplies (`caller`); no payload field is ever read as
 *    an identity, role or permission;
 *  - every payload is `unknown` and is shape-checked here before any use case sees it;
 *  - the response is one serialisable envelope, and unexpected failures become a generic error
 *    (details go to the redacting logger, never to the browser).
 */
export type ApiErrorCode = DomainError['code'] | 'INTERNAL' | 'UNKNOWN_FUNCTION';

export type ApiResponse<T = unknown> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false;
      readonly error: {
        readonly code: ApiErrorCode;
        readonly message: string;
        readonly field: string | null;
      };
    };

type Payload = Readonly<Record<string, unknown>>;
type Handler = (
  deps: Deps,
  caller: Caller,
  payload: Payload,
  host: HostIssue | null,
  portalRequestKey: string | null,
) => Promise<Result<unknown>>;

const noPortalRequest = (): Result<never> => ({
  ok: false,
  error: notFound('Acceptance request'),
});

const noHost = (): Result<never> => ({
  ok: false,
  error: forbidden('This view is only available inside a Jira issue.'),
});

const bad = (field: string, message: string): Result<never> => ({
  ok: false,
  error: new DomainError('VALIDATION_FAILED', message, { field }),
});

function idOf(payload: Payload): string | null {
  const id = payload['id'];
  return typeof id === 'string' && id.length > 0 && id.length <= 64 ? id : null;
}

function versionOf(payload: Payload): number | null {
  const v = payload['expectedRowVersion'];
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 ? v : null;
}

/** Wraps a use case that needs an `id` (and optionally the version the user last saw). */
function withId(
  run: (deps: Deps, caller: Caller, id: string, payload: Payload) => Promise<Result<unknown>>,
): Handler {
  return (deps, caller, payload) => {
    const id = idOf(payload);
    return id === null
      ? Promise.resolve(bad('id', 'id is required.'))
      : run(deps, caller, id, payload);
  };
}

function withIdAndVersion(
  run: (
    deps: Deps,
    caller: Caller,
    id: string,
    version: number,
    payload: Payload,
  ) => Promise<Result<unknown>>,
): Handler {
  return withId((deps, caller, id, payload) => {
    const version = versionOf(payload);
    return version === null
      ? Promise.resolve(bad('expectedRowVersion', 'expectedRowVersion is required.'))
      : run(deps, caller, id, version, payload);
  });
}

const HANDLERS: Readonly<Record<string, Handler>> = {
  whoAmI: async (deps, caller) => ({
    ok: true,
    value: {
      isEditor: await isEditor(deps, caller),
      isAdmin: await deps.authorizer.isJiraAdmin(caller.accountId).catch(() => false),
      ...(await getDisplaySettings(deps)),
    },
  }),
  listCommitments: (deps, caller, p) => listCommitments(deps, caller, p),
  getCommitment: withId((deps, caller, id) => getCommitment(deps, caller, id)),
  getAuditHistory: withId((deps, caller, id, p) => getAuditHistory(deps, caller, id, p['limit'])),
  createCommitment: async (deps, caller, p) => {
    const created = await createCommitment(deps, caller, p['commitment']);
    // "Save and activate" evaluates at once; "Save as Draft" does not.
    if (!created.ok || p['activate'] !== true) return created;
    return activateCommitment(deps, caller, created.value.id, created.value.rowVersion);
  },
  updateCommitment: withIdAndVersion((deps, caller, id, v, p) =>
    updateCommitment(deps, caller, id, v, p['patch'], p['reason']),
  ),
  activateCommitment: withIdAndVersion((deps, caller, id, v) =>
    activateCommitment(deps, caller, id, v),
  ),
  waiveCommitment: withIdAndVersion((deps, caller, id, v, p) =>
    waiveCommitment(deps, caller, id, v, p['reason']),
  ),
  // After a customer's gap report: an Editor says the gap is fixed so Kept may ask again (ADR 0022).
  markReadyForReacceptance: withId((deps, caller, id, p) =>
    markReadyForReacceptance(deps, caller, id, p['reason']),
  ),
  // JSM request recovery (ADR 0023, Editors only): link an unknown request, raise a new one, retry a refusal.
  // None of them sends a create: the next recompute does, through the normal claim and fence.
  resolveUnknownAcceptance: (deps, caller, p) => resolveUnknownAcceptance(deps, caller, p),
  retryRefusedAcceptance: (deps, caller, p) => retryRefusedAcceptance(deps, caller, p),
  renegotiateCommitment: withIdAndVersion((deps, caller, id, v, p) =>
    renegotiateCommitment(deps, caller, id, v, {
      newDueDate: p['newDueDate'],
      reason: p['reason'],
      ...(p['newGraceDays'] === undefined ? {} : { newGraceDays: p['newGraceDays'] }),
    }),
  ),
  searchIssues: (deps, caller, p) => searchIssues(deps, caller, p['query'] ?? '', p['projectKey']),
  listProjects: (deps, caller, p) => listProjects(deps, caller, p['query']),
  linkIssue: withId((deps, caller, id, p) =>
    linkIssue(deps, caller, id, p['issueKey'], p['role'] ?? 'PRIMARY'),
  ),
  unlinkIssue: withId((deps, caller, id, p) => {
    const issueId = p['issueId'];
    return typeof issueId === 'string'
      ? unlinkIssue(deps, caller, id, issueId)
      : Promise.resolve(bad('issueId', 'issueId is required.'));
  }),
  // v2 read models (server-side; ARR is absent from the response for non-editors).
  getLedgerView: (deps, caller, p) => getLedgerView(deps, caller, p['query']),
  getCommitmentView: withId((deps, caller, id) => getCommitmentView(deps, caller, id)),
  getRiskQueue: (deps, caller) => getRiskQueue(deps, caller),
  // Promise Protection: the ranked, read-only list of what needs doing today (no ARR, saves nothing).
  getProtectionCenter: (deps, caller) => getProtectionCenter(deps, caller),
  // Which promises depend on the same Jira issue or release (read-only, no ARR).
  getDependencyImpact: (deps, caller, p) => getDependencyImpact(deps, caller, p['query']),
  // Auto-discovery (ADR 0019): suggestions from Jira, decided by an editor.
  getDiscoveryInbox: (deps, caller) => getDiscoveryInbox(deps, caller),
  approveDiscoveryCandidate: (deps, caller, p) => approveDiscoveryCandidate(deps, caller, p),
  decideDiscoveryCandidate: (deps, caller, p) => decideDiscoveryCandidate(deps, caller, p),
  // The customer-facing Proof Pack: a field-by-field allow-list, no ARR, identical for every role.
  getProofPack: withId((deps, caller, id) => getProofPack(deps, caller, id)),
  getEvidenceQuality: withId((deps, caller, id) => getEvidenceQuality(deps, caller, id)),
  exportLedgerCsv: (deps, caller, p) => exportLedgerCsv(deps, caller, p['query']),
  getForecastDrift: withId((deps, caller, id) => getForecastDrift(deps, caller, id)),
  // Release what-if (read-only, never saved): versions of a project, then the impact of moving one.
  listReleaseVersions: (deps, caller, p) => listReleaseVersions(deps, caller, p['projectKey']),
  previewReleaseSlip: (deps, caller, p) => previewReleaseSlip(deps, caller, p),
  previewImport: (deps, caller, p) => previewImport(deps, caller, p['text'], p['mapping']),
  commitImport: (deps, caller, p) => commitImport(deps, caller, p['text'], p['mapping']),
  // JSM portal functions: the request key comes from the platform module context, never the
  // payload; anyone who is not the request's customer gets NOT_FOUND (the module renders nothing).
  getPortalAcceptance: (deps, caller, _p, _h, key) =>
    key === null ? Promise.resolve(noPortalRequest()) : getPortalAcceptance(deps, caller, key),
  confirmDelivery: (deps, caller, _p, _h, key) =>
    key === null ? Promise.resolve(noPortalRequest()) : confirmDelivery(deps, caller, key),
  reportGap: (deps, caller, p, _h, key) =>
    key === null ? Promise.resolve(noPortalRequest()) : reportGap(deps, caller, key, p['note']),
  // Issue-panel functions: the issue comes from the platform context (`host`), never the payload.
  getIssueContext: (deps, caller, _p, host) =>
    host === null ? Promise.resolve(noHost()) : getIssueContext(deps, caller, host),
  simulateSlip: (deps, caller, p, host) =>
    host === null ? Promise.resolve(noHost()) : simulateSlip(deps, caller, host, p),
  // The inspector's what-if on the global page: the host issue is the commitment's own primary link.
  simulateCommitmentSlip: withId((deps, caller, id, p) =>
    simulateCommitmentSlip(deps, caller, id, p),
  ),
  previewEvaluation: withId((deps, caller, id) => previewEvaluation(deps, caller, id)),
  reevaluateCommitment: withId((deps, caller, id) => reevaluateCommitment(deps, caller, id)),
  getSettings: (deps, caller) => getSettings(deps, caller),
  // Automation Center (administrators only): evidence-based status of every automation.
  getAutomationStatus: (deps, caller) => getAutomationStatus(deps, caller),
  getSetupStatus: (deps, caller) => getSetupStatus(deps, caller),
  // Acceptance setup (administrators only): service desk, request type and customer contacts.
  getAcceptanceSetup: (deps, caller) => getAcceptanceSetup(deps, caller),
  listServiceDesks: (deps, caller) => listServiceDesks(deps, caller),
  listRequestTypes: (deps, caller, p) => listRequestTypes(deps, caller, p['serviceDeskId']),
  updateSettings: (deps, caller, p) => updateSettings(deps, caller, p['settings']),
};

export const API_FUNCTIONS: readonly string[] = Object.keys(HANDLERS);

/**
 * The Forge module an invocation came from, taken by the resolver from the platform-supplied
 * context and never from the payload. One resolver serves every module, so without this a JSM
 * portal customer (who may open only the acceptance panel) could call any other function by name.
 */
export type ModuleKind = 'GLOBAL_PAGE' | 'ISSUE_PANEL' | 'PORTAL';

const MODULE_KINDS: readonly ModuleKind[] = ['GLOBAL_PAGE', 'ISSUE_PANEL', 'PORTAL'];

/** Functions for the JSM portal acceptance panel. Nothing else may run there. */
const PORTAL_FUNCTIONS: ReadonlySet<string> = new Set([
  'getPortalAcceptance',
  'confirmDelivery',
  'reportGap',
]);
/** Functions for the Jira issue panel (they also need the host issue the platform supplies). */
const ISSUE_PANEL_FUNCTIONS: ReadonlySet<string> = new Set(['getIssueContext', 'simulateSlip']);

/**
 * Where a function may run. Allow-list by exception: a function that is in neither set above is for
 * the Kept page only, so a new function added later is closed to the portal and the panel by default.
 */
export function modulesAllowedFor(name: string): readonly ModuleKind[] {
  if (PORTAL_FUNCTIONS.has(name)) return ['PORTAL'];
  if (ISSUE_PANEL_FUNCTIONS.has(name)) return ['ISSUE_PANEL'];
  return ['GLOBAL_PAGE'];
}

function moduleOf(caller: unknown): ModuleKind | null {
  const value =
    typeof caller === 'object' && caller !== null
      ? (caller as Record<string, unknown>)['module']
      : undefined;
  return MODULE_KINDS.find((m) => m === value) ?? null;
}

function asPayload(value: unknown): Payload {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Payload)
    : {};
}

const ISSUE_ID_RE = /^[1-9]\d{0,18}$/;
const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]{1,49}-[1-9]\d{0,9}$/;

/** Fail closed: anything that is not a well-formed issue id and key is "no host issue". */
function asHostIssue(value: unknown): HostIssue | null {
  if (typeof value !== 'object' || value === null) return null;
  const { issueId, issueKey } = value as Record<string, unknown>;
  return typeof issueId === 'string' &&
    ISSUE_ID_RE.test(issueId) &&
    typeof issueKey === 'string' &&
    ISSUE_KEY_RE.test(issueKey)
    ? { issueId, issueKey }
    : null;
}

const FAIL: ApiResponse<never> = {
  ok: false,
  error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.', field: null },
};

export async function handleApiRequest(
  deps: Deps,
  caller: unknown,
  name: string,
  payload: unknown,
  /** Platform-supplied host issue (issue-context module only); validated, never taken from `payload`. */
  host: unknown = null,
  /** Platform-supplied JSM request key (portal module only); validated, never taken from `payload`. */
  portalRequestKey: unknown = null,
): Promise<ApiResponse> {
  // Fail closed: no platform-supplied identity, no access (even to read-only data).
  const accountId =
    typeof caller === 'object' && caller !== null
      ? (caller as Record<string, unknown>)['accountId']
      : undefined;
  if (typeof accountId !== 'string' || accountId.length === 0 || accountId.length > 128) {
    return {
      ok: false,
      error: { code: 'FORBIDDEN', message: 'You must be signed in to use Kept.', field: null },
    };
  }
  const module = moduleOf(caller);
  const handler = Object.hasOwn(HANDLERS, name) ? HANDLERS[name] : undefined;
  if (handler !== undefined && (module === null || !modulesAllowedFor(name).includes(module))) {
    // Fail closed: an unrecognised module (or a function the module may not run) gets nothing.
    deps.logger.warn('api.module_denied', { fn: name, module: module ?? 'UNKNOWN' });
    return {
      ok: false,
      error: {
        code: 'FORBIDDEN',
        message: 'This request is not available from here.',
        field: null,
      },
    };
  }
  if (handler === undefined) {
    return {
      ok: false,
      error: { code: 'UNKNOWN_FUNCTION', message: 'Unknown request.', field: null },
    };
  }
  try {
    const key =
      typeof portalRequestKey === 'string' && ISSUE_KEY_RE.test(portalRequestKey)
        ? portalRequestKey
        : null;
    const result = await handler(deps, { accountId }, asPayload(payload), asHostIssue(host), key);
    if (result.ok) return { ok: true, data: result.value };
    const { code, message, field } = result.error;
    return { ok: false, error: { code, message, field } };
  } catch (error) {
    deps.logger.error('api.unhandled', {
      fn: name,
      kind: error instanceof PersistenceError ? error.code : 'ERROR',
      ...(error instanceof PersistenceError ? error.context : {}),
    });
    return FAIL;
  }
}
