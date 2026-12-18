import type { CommitmentLink, IssueEvidenceReader, Logger } from '../../application/ports';
import type { EvidenceVersion, IssueEvidence } from '../../domain/forecast/evidence-quality';
import { toDateOnlyInZone } from '../../domain/shared/dates';
import type { DateOnly } from '../../domain/shared/dates';
import { jiraTimestampToInstant } from './jira-delivery-facts';
import { asRecord, failureOf, withRetry } from './jira-gateway';
import type { JiraGateway, Sleep } from './jira-gateway';

/**
 * The fields the evidence-quality checks need. Read separately from the forecast facts on purpose:
 * `updated` changes on every Jira edit, and the forecast's input hash must not.
 */
const FIELDS = ['status', 'resolutiondate', 'assignee', 'updated', 'fixVersions'] as const;
const CONCURRENCY = 5;

class Failed extends Error {
  constructor(readonly kind: 'NOT_ACCESSIBLE' | 'FAILED') {
    super(kind);
  }
}

function str(record: Record<string, unknown>, key: string): string | null {
  const v = record[key];
  return typeof v === 'string' && v.length > 0 ? v : null;
}

/** Read-only, as the app: the same identity the forecast reads with. Never writes to Jira. */
export function createJiraIssueEvidence(options: {
  readonly gateway: JiraGateway;
  readonly timeZone: string;
  readonly logger: Logger;
  readonly sleep: Sleep;
}): IssueEvidenceReader {
  const { gateway, logger, sleep } = options;

  async function versionOf(
    id: string,
    cache: Map<string, Promise<EvidenceVersion>>,
  ): Promise<EvidenceVersion> {
    let pending = cache.get(id);
    if (pending === undefined) {
      pending = (async () => {
        const response = await withRetry(() => gateway.getVersion('app', id), sleep);
        if (response.status < 200 || response.status >= 300) throw new Failed('FAILED');
        const body = asRecord(response.body);
        const name = body === null ? null : str(body, 'name');
        if (body === null || name === null || typeof body['released'] !== 'boolean') {
          throw new Failed('FAILED');
        }
        return { id, name, released: body['released'] };
      })();
      cache.set(id, pending);
    }
    return pending;
  }

  async function readOne(
    link: CommitmentLink,
    cache: Map<string, Promise<EvidenceVersion>>,
  ): Promise<IssueEvidence> {
    const identity = { issueId: link.issueId, issueKey: link.issueKey, role: link.role };
    try {
      const response = await withRetry(() => gateway.getIssue('app', link.issueId, FIELDS), sleep);
      if (response.status < 200 || response.status >= 300) {
        const kind = failureOf(response.status);
        throw new Failed(
          kind === 'NOT_FOUND' || kind === 'PERMISSION_DENIED' ? 'NOT_ACCESSIBLE' : 'FAILED',
        );
      }
      const fields = asRecord(asRecord(response.body)?.['fields']);
      if (fields === null) throw new Failed('FAILED');
      // Jira answers `assignee: null` for unassigned work. A missing key is a malformed answer, and
      // an unknown assignee must never be read as "unassigned".
      if (!('assignee' in fields)) throw new Failed('FAILED');
      const category = asRecord(asRecord(fields['status'])?.['statusCategory']);
      const categoryKey = category === null ? null : str(category, 'key');
      if (categoryKey === null) throw new Failed('FAILED');

      let updatedOn: DateOnly | null = null;
      const updated = fields['updated'];
      if (typeof updated === 'string') {
        const instant = jiraTimestampToInstant(updated);
        const day = instant === null ? null : toDateOnlyInZone(instant, options.timeZone);
        updatedOn = day?.ok === true ? day.value : null;
      }

      const raw = fields['fixVersions'];
      const ids: string[] = [];
      if (raw !== null && raw !== undefined) {
        if (!Array.isArray(raw)) throw new Failed('FAILED');
        for (const entry of raw) {
          const id = str(asRecord(entry) ?? {}, 'id');
          if (id === null) throw new Failed('FAILED');
          ids.push(id);
        }
      }
      const fixVersions = await Promise.all(ids.map((id) => versionOf(id, cache)));
      const resolved = fields['resolutiondate'];
      return {
        read: 'OK',
        ...identity,
        assigned: fields['assignee'] !== null,
        isResolved: categoryKey === 'done' || typeof resolved === 'string',
        updatedOn,
        fixVersions,
      };
    } catch (cause) {
      if (cause instanceof Failed) return { read: cause.kind, ...identity };
      logger.error('jira.evidence_issue_failed', { issueId: link.issueId });
      return { read: 'FAILED', ...identity };
    }
  }

  return {
    async read(links) {
      const cache = new Map<string, Promise<EvidenceVersion>>();
      const out = new Array<IssueEvidence>(links.length);
      let cursor = 0;
      async function worker(): Promise<void> {
        for (;;) {
          const index = cursor;
          cursor += 1;
          const link = links[index];
          if (link === undefined) return;
          out[index] = await readOne(link, cache);
        }
      }
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, links.length) }, worker));
      return out;
    },
  };
}
