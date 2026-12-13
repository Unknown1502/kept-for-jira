import { notFound, validationError } from '../../domain/shared/domain-error';
import { err, ok } from '../../domain/shared/result';
import type { Result } from '../../domain/shared/result';
import { decideAcceptance, getAcceptanceView } from '../acceptance-service';
import { getDisplaySettings } from '../display-settings';
import type { Caller, Deps } from '../ports';
import { formatDate } from './format';
import { dayOf, deliveredOn, loadOne } from './portfolio';

/** Settings key for the vendor name shown to customers (app setting, e.g. "Northwind Analytics"). */
export const VENDOR_NAME_KEY = 'vendor_name';
export const MIN_GAP_NOTE = 10;

/**
 * Everything the JSM portal module may receive. Built field by field from an allow-list, never by
 * filtering an internal record, so a new internal field cannot leak by default. No ARR, forecast,
 * slack, risk, consequence, owner, internal notes, audit actors, Jira keys or other commitments.
 */
export interface PortalAcceptance {
  readonly vendor: string;
  readonly promise: string;
  readonly contractDate: string;
  readonly deliveredOn: string | null;
  readonly decision: 'Awaiting response' | 'Accepted' | 'Gap reported';
  readonly decidedAt: string | null;
  readonly gapNote: string | null;
  readonly canDecide: boolean;
}

const DECISION: Readonly<Record<string, PortalAcceptance['decision']>> = {
  REQUESTED: 'Awaiting response',
  CONFIRMED: 'Accepted',
  GAP_REPORTED: 'Gap reported',
};

/**
 * The request key comes from the platform module context (never the payload), and the caller must
 * be the request's customer: otherwise NOT_FOUND, indistinguishable from "not a Kept request", so
 * the module renders nothing and nothing hints that internal promises exist.
 */
export async function getPortalAcceptance(
  deps: Deps,
  caller: Caller,
  requestKey: string,
): Promise<Result<PortalAcceptance>> {
  const view = await getAcceptanceView(deps, caller, requestKey);
  if (!view.ok) return view;
  const acceptance = await deps.acceptances.getByRequestKey(requestKey);
  if (acceptance === null) return err(notFound('Acceptance request'));
  const commitment = await deps.commitments.getById(acceptance.commitmentId);
  if (commitment === null) return err(notFound('Acceptance request'));
  const [display, vendor, loaded] = await Promise.all([
    getDisplaySettings(deps),
    deps.settings.get(VENDOR_NAME_KEY),
    loadOne(deps, commitment),
  ]);
  const delivered = deliveredOn(loaded);
  return ok({
    vendor: vendor === null || vendor.trim() === '' ? 'Your vendor' : vendor,
    promise: commitment.title,
    contractDate: formatDate(commitment.dueDate),
    deliveredOn: delivered === null ? null : formatDate(delivered),
    decision: DECISION[acceptance.state] ?? 'Awaiting response',
    decidedAt:
      acceptance.decidedAt === null
        ? null
        : formatDate(dayOf(acceptance.decidedAt, display.timeZone)),
    gapNote: acceptance.state === 'GAP_REPORTED' ? acceptance.note : null,
    canDecide: view.value.decidable,
  });
}

export async function confirmDelivery(
  deps: Deps,
  caller: Caller,
  requestKey: string,
): Promise<Result<PortalAcceptance>> {
  const decided = await decideAcceptance(deps, caller, requestKey, 'CONFIRM', null);
  if (!decided.ok) return decided;
  return getPortalAcceptance(deps, caller, requestKey);
}

export async function reportGap(
  deps: Deps,
  caller: Caller,
  requestKey: string,
  note: unknown,
): Promise<Result<PortalAcceptance>> {
  if (typeof note !== 'string' || note.trim().length < MIN_GAP_NOTE) {
    return err(
      validationError(
        'note',
        `Describe what is missing in at least ${String(MIN_GAP_NOTE)} characters.`,
      ),
    );
  }
  const decided = await decideAcceptance(deps, caller, requestKey, 'REPORT_GAP', note.trim());
  if (!decided.ok) return decided;
  return getPortalAcceptance(deps, caller, requestKey);
}
