import type {
  JsmDirectory,
  Logger,
  RequestTypeSummary,
  ServiceDeskSummary,
} from '../../application/ports';
import { JSM_ID_RE } from '../../application/acceptance-config';
import { asRecord, failureOf, withRetry } from '../jira/jira-gateway';
import type { Sleep } from '../jira/jira-gateway';
import type { JsmGateway } from './jsm-gateway';

function str(record: Record<string, unknown> | null, key: string): string | null {
  const v = record?.[key];
  if (typeof v === 'number' && Number.isInteger(v)) return String(v);
  return typeof v === 'string' && v.length > 0 ? v : null;
}

/** Lists service desks and request types as the invoking administrator (Jira decides what they see). */
export function createJsmDirectory(options: {
  readonly gateway: JsmGateway;
  readonly invokerAccountId: string;
  readonly sleep: Sleep;
  readonly logger: Logger;
}): JsmDirectory {
  const { gateway, sleep, logger } = options;
  return {
    async listServiceDesks(asAccountId) {
      if (asAccountId !== options.invokerAccountId) return { ok: false, reason: 'FETCH_FAILED' };
      try {
        const response = await withRetry(() => gateway.listServiceDesks('user', 0, 50), sleep);
        if (response.status < 200 || response.status >= 300) {
          return { ok: false, reason: failureOf(response.status) };
        }
        const values = asRecord(response.body)?.['values'];
        if (!Array.isArray(values)) return { ok: false, reason: 'FETCH_FAILED' };
        const serviceDesks: ServiceDeskSummary[] = [];
        for (const entry of values) {
          const r = asRecord(entry);
          const id = str(r, 'id');
          if (id === null || !JSM_ID_RE.test(id)) continue;
          serviceDesks.push({
            id,
            name: str(r, 'projectName') ?? id,
            projectKey: str(r, 'projectKey') ?? '',
          });
        }
        return { ok: true, serviceDesks };
      } catch {
        logger.error('jsm.service_desks_failed', {});
        return { ok: false, reason: 'FETCH_FAILED' };
      }
    },

    async listRequestTypes(asAccountId, serviceDeskId) {
      if (asAccountId !== options.invokerAccountId || !JSM_ID_RE.test(serviceDeskId)) {
        return { ok: false, reason: 'FETCH_FAILED' };
      }
      try {
        const response = await withRetry(
          () => gateway.listRequestTypes('user', serviceDeskId, 0, 50),
          sleep,
        );
        if (response.status < 200 || response.status >= 300) {
          return { ok: false, reason: failureOf(response.status) };
        }
        const values = asRecord(response.body)?.['values'];
        if (!Array.isArray(values)) return { ok: false, reason: 'FETCH_FAILED' };
        const requestTypes: RequestTypeSummary[] = [];
        for (const entry of values) {
          const r = asRecord(entry);
          const id = str(r, 'id');
          if (id === null || !JSM_ID_RE.test(id)) continue;
          requestTypes.push({ id, name: str(r, 'name') ?? id });
        }
        return { ok: true, requestTypes };
      } catch {
        logger.error('jsm.request_types_failed', {});
        return { ok: false, reason: 'FETCH_FAILED' };
      }
    },
  };
}
