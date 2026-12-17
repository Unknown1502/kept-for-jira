import { validationError } from '../domain/shared/domain-error';
import { err, ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import {
  CONTACT_ACCOUNT_RE,
  contactSettingKey,
  JSM_ID_RE,
  JSM_REQUEST_TYPE_KEY,
  JSM_SERVICE_DESK_KEY,
} from './acceptance-config';
import type { Caller, Deps, RequestTypeSummary, ServiceDeskSummary } from './ports';
import { requireAdmin } from './support';

/** One Kept customer and the portal customer their acceptance requests are raised for. */
export interface CustomerContact {
  readonly customerKey: string;
  readonly customerName: string;
  /** Atlassian account id of the JSM portal customer; null until an administrator maps one. */
  readonly contactAccountId: string | null;
}

export interface AcceptanceSetup {
  readonly serviceDeskId: string | null;
  readonly requestTypeId: string | null;
  readonly customers: readonly CustomerContact[];
  /** True when a request could be raised for every customer listed. */
  readonly ready: boolean;
  /** More customers exist than are listed here. */
  readonly truncated: boolean;
}

const PAGE = 100;
const MAX_CUSTOMERS = 200;

/** Administrators see what acceptance needs and what is still missing. */
export async function getAcceptanceSetup(
  deps: Deps,
  caller: Caller,
): Promise<Result<AcceptanceSetup>> {
  const allowed = await requireAdmin(deps, caller);
  if (!allowed.ok) return allowed;

  const customers = new Map<string, string>();
  let after: string | null = null;
  let truncated = false;
  for (;;) {
    const batch = await deps.commitments.listOpen(after, PAGE);
    for (const c of batch) {
      if (customers.size >= MAX_CUSTOMERS && !customers.has(c.customerKey)) {
        truncated = true;
        continue;
      }
      if (!customers.has(c.customerKey)) customers.set(c.customerKey, c.customerName);
    }
    const last = batch.at(-1);
    if (last === undefined || batch.length < PAGE) break;
    after = last.id;
  }

  const [desk, requestType] = await Promise.all([
    deps.settings.get(JSM_SERVICE_DESK_KEY),
    deps.settings.get(JSM_REQUEST_TYPE_KEY),
  ]);
  const rows: CustomerContact[] = [];
  for (const [customerKey, customerName] of [...customers].sort((a, b) =>
    a[1].localeCompare(b[1]),
  )) {
    const stored = await deps.settings.get(contactSettingKey(customerKey));
    rows.push({
      customerKey,
      customerName,
      contactAccountId: stored !== null && CONTACT_ACCOUNT_RE.test(stored) ? stored : null,
    });
  }
  const serviceDeskId = desk !== null && JSM_ID_RE.test(desk) ? desk : null;
  const requestTypeId = requestType !== null && JSM_ID_RE.test(requestType) ? requestType : null;
  return ok({
    serviceDeskId,
    requestTypeId,
    customers: rows,
    ready:
      serviceDeskId !== null &&
      requestTypeId !== null &&
      rows.every((r) => r.contactAccountId !== null),
    truncated,
  });
}

function failure(reason: string): string {
  return reason === 'PERMISSION_DENIED'
    ? 'Jira did not allow Kept to read Jira Service Management here. Check that you can see the service desk.'
    : 'Jira Service Management could not be reached right now. Try again.';
}

export async function listServiceDesks(
  deps: Deps,
  caller: Caller,
): Promise<Result<readonly ServiceDeskSummary[]>> {
  const allowed = await requireAdmin(deps, caller);
  if (!allowed.ok) return allowed;
  const found = await deps.jsm.listServiceDesks(caller.accountId);
  return found.ok
    ? ok(found.serviceDesks)
    : err(validationError('serviceDesk', failure(found.reason)));
}

export async function listRequestTypes(
  deps: Deps,
  caller: Caller,
  serviceDeskId: unknown,
): Promise<Result<readonly RequestTypeSummary[]>> {
  const allowed = await requireAdmin(deps, caller);
  if (!allowed.ok) return allowed;
  if (typeof serviceDeskId !== 'string' || !JSM_ID_RE.test(serviceDeskId)) {
    return err(validationError('serviceDeskId', 'Choose a service desk from the list.'));
  }
  const found = await deps.jsm.listRequestTypes(caller.accountId, serviceDeskId);
  return found.ok
    ? ok(found.requestTypes)
    : err(validationError('requestType', failure(found.reason)));
}
