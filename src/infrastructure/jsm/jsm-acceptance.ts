import {
  AcceptanceNotConfiguredError,
  CONTACT_ACCOUNT_RE,
  contactSettingKey,
  JSM_ID_RE,
  JSM_REQUEST_TYPE_KEY,
  JSM_SERVICE_DESK_KEY,
} from '../../application/acceptance-config';
import type { AcceptanceGateway, Logger, SettingsRepository } from '../../application/ports';
import { asRecord, withRetry } from '../jira/jira-gateway';
import type { Sleep } from '../jira/jira-gateway';
import type { JsmGateway } from './jsm-gateway';

const MAX_SUMMARY = 240;

/**
 * Raises the delivery-confirmation request in JSM for the mapped portal customer.
 *
 * Idempotency (honest): the summary carries a marker derived from (commitment, delivery cycle).
 * Before creating, the gateway asks JSM for an existing request carrying that marker and reuses it,
 * so a crash after creation never produces a second request. If that lookup itself fails the
 * gateway THROWS instead of creating blind. Whether JSM's `searchTerm` finds the marker on a live
 * site is NOT verified.
 *
 * What the customer can read in the request is an allow-list: the promise title, the marker and a
 * fixed sentence. No ARR, forecast, consequence, owner or Jira key is ever put in the request.
 */
export function createJsmAcceptanceGateway(options: {
  readonly jsm: JsmGateway;
  readonly settings: SettingsRepository;
  readonly sleep: Sleep;
  readonly logger: Logger;
}): AcceptanceGateway {
  const { jsm, settings, sleep, logger } = options;
  return {
    async createRequest(input) {
      const [serviceDeskId, requestTypeId, contact] = await Promise.all([
        settings.get(JSM_SERVICE_DESK_KEY),
        settings.get(JSM_REQUEST_TYPE_KEY),
        settings.get(contactSettingKey(input.customerKey)),
      ]);
      if (serviceDeskId === null || !JSM_ID_RE.test(serviceDeskId)) {
        throw new AcceptanceNotConfiguredError('SERVICE_DESK');
      }
      if (requestTypeId === null || !JSM_ID_RE.test(requestTypeId)) {
        throw new AcceptanceNotConfiguredError('REQUEST_TYPE');
      }
      if (contact === null || !CONTACT_ACCOUNT_RE.test(contact)) {
        throw new AcceptanceNotConfiguredError('CUSTOMER_CONTACT');
      }

      const marker = `KEPT-${input.commitmentId.slice(0, 8).toUpperCase()}-C${String(input.deliveryCycle)}`;
      const found = await withRetry(() => jsm.findRequests(serviceDeskId, marker, 10), sleep);
      if (found.status < 200 || found.status >= 300) {
        throw new Error(`request lookup failed: ${String(found.status)}`);
      }
      const values = asRecord(found.body)?.['values'];
      if (!Array.isArray(values)) throw new Error('request lookup malformed');
      for (const entry of values) {
        const existing = asRecord(entry);
        if (existing !== null && JSON.stringify(existing).includes(marker)) {
          const reused = requestOf(existing, contact);
          if (reused !== null) {
            logger.info('acceptance.request_reused', { commitmentId: input.commitmentId });
            return reused;
          }
        }
      }

      const suffix = ` [${marker}]`;
      const title = input.title.replace(/\s+/g, ' ').trim();
      const summary = `Please confirm delivery: ${title.slice(0, MAX_SUMMARY - suffix.length - 26)}${suffix}`;
      const created = await withRetry(
        () =>
          jsm.createRequest({
            serviceDeskId,
            requestTypeId,
            summary,
            description:
              'Your vendor has marked this commitment as delivered. Open this request, then confirm the delivery or report what is missing.',
            raiseOnBehalfOf: contact,
          }),
        sleep,
      );
      if (created.status !== 201 && created.status !== 200) {
        throw new Error(`request creation failed: ${String(created.status)}`);
      }
      const made = requestOf(asRecord(created.body), contact);
      if (made === null) throw new Error('request creation returned no key');
      return made;
    },
  };
}

function requestOf(
  record: Record<string, unknown> | null,
  fallbackAccount: string,
): { requestKey: string; requestId: string; reporterAccountId: string } | null {
  const key = record?.['issueKey'];
  const idRaw = record?.['issueId'];
  const id = typeof idRaw === 'number' ? String(idRaw) : idRaw;
  if (typeof key !== 'string' || typeof id !== 'string') return null;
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
