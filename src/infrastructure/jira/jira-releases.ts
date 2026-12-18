import type { Logger, ReleaseDirectory, ReleaseVersion } from '../../application/ports';
import { parseDateOnly } from '../../domain/shared/dates';
import type { DateOnly } from '../../domain/shared/dates';
import { PROJECT_KEY_RE } from './jira-issues';
import { asRecord, failureOf, withRetry } from './jira-gateway';
import type { JiraGateway, Sleep } from './jira-gateway';

const ID_RE = /^[1-9]\d{0,18}$/;
/** A project with more versions than this is truncated, and the caller says so. */
const MAX_VERSIONS = 200;

/** Lists project versions as the invoking user (Jira applies Browse Projects permission). */
export function createJiraReleaseDirectory(options: {
  readonly gateway: JiraGateway;
  readonly invokerAccountId: string;
  readonly sleep: Sleep;
  readonly logger: Logger;
}): ReleaseDirectory {
  const { gateway, sleep, logger } = options;
  return {
    async list(asAccountId, projectKey) {
      if (asAccountId !== options.invokerAccountId) return { ok: false, reason: 'FETCH_FAILED' };
      // The key is about to become a URL path segment: accept only the Jira key shape.
      if (!PROJECT_KEY_RE.test(projectKey)) return { ok: false, reason: 'NOT_FOUND' };
      try {
        const response = await withRetry(
          () => gateway.listProjectVersions('user', projectKey),
          sleep,
        );
        if (response.status < 200 || response.status >= 300) {
          return { ok: false, reason: failureOf(response.status) };
        }
        if (!Array.isArray(response.body)) return { ok: false, reason: 'FETCH_FAILED' };
        const versions: ReleaseVersion[] = [];
        for (const entry of response.body.slice(0, MAX_VERSIONS)) {
          const record = asRecord(entry);
          const id = record?.['id'];
          const name = record?.['name'];
          if (typeof id !== 'string' || !ID_RE.test(id) || typeof name !== 'string') {
            return { ok: false, reason: 'FETCH_FAILED' };
          }
          let releaseDate: DateOnly | null = null;
          const raw = record?.['releaseDate'];
          if (raw !== undefined && raw !== null) {
            const parsed = typeof raw === 'string' ? parseDateOnly(raw) : null;
            // A date Jira sent that we cannot read is a failed read, never "no date".
            if (!parsed?.ok) return { ok: false, reason: 'FETCH_FAILED' };
            releaseDate = parsed.value;
          }
          versions.push({
            id,
            name: name.slice(0, 100),
            released: record?.['released'] === true,
            archived: record?.['archived'] === true,
            releaseDate,
          });
        }
        return { ok: true, versions, truncated: response.body.length > MAX_VERSIONS };
      } catch {
        logger.error('jira.versions_failed', {});
        return { ok: false, reason: 'FETCH_FAILED' };
      }
    },
  };
}
