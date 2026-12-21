import type { DeliveryFactsProvider, Logger } from '../../application/ports';
import type {
  AvailableIssueFact,
  FixVersionFact,
  IssueUnavailableReason,
  LinkedIssueFact,
  OpenChildFact,
} from '../../domain/forecast/forecast.types';
import { parseDateOnly, parseInstant, toDateOnlyInZone } from '../../domain/shared/dates';
import type { DateOnly, IsoInstant } from '../../domain/shared/dates';
import { asRecord, failureOf, withRetry } from './jira-gateway';
import type { JiraGateway, JiraResponse, Sleep } from './jira-gateway';

const ISSUE_FIELDS = ['status', 'resolutiondate', 'duedate', 'fixVersions', 'project'] as const;
const CHILD_FIELDS = ['duedate', 'fixVersions'] as const;
const PAGE_SIZE = 100;
/** 5 pages x 100: a bounded cost per evaluation. Beyond it the fact says so (PARTIAL_DATA). */
const MAX_CHILD_PAGES = 5;
const CONCURRENCY = 5;

class Unavailable extends Error {
  constructor(readonly reason: IssueUnavailableReason) {
    super(reason);
  }
}

/** Jira timestamps look like 2027-01-17T12:34:00.000+0000 (offset without a colon). */
export function jiraTimestampToInstant(text: string): IsoInstant | null {
  const normalised = text.replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  const ms = Date.parse(normalised);
  if (Number.isNaN(ms)) return null;
  const parsed = parseInstant(new Date(ms).toISOString());
  return parsed.ok ? parsed.value : null;
}

function str(record: Record<string, unknown>, key: string): string | null {
  const v = record[key];
  return typeof v === 'string' && v.length > 0 ? v : null;
}

function optionalDate(record: Record<string, unknown>, key: string): DateOnly | null {
  const v = record[key];
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string') throw new Unavailable('FETCH_FAILED');
  const parsed = parseDateOnly(v);
  if (!parsed.ok) throw new Unavailable('FETCH_FAILED');
  return parsed.value;
}

function ensureOk(response: JiraResponse): Record<string, unknown> {
  if (response.status < 200 || response.status >= 300)
    throw new Unavailable(failureOf(response.status));
  const body = asRecord(response.body);
  if (body === null) throw new Unavailable('FETCH_FAILED');
  return body;
}

export function createJiraDeliveryFacts(options: {
  readonly gateway: JiraGateway;
  readonly now: () => IsoInstant;
  /** IANA zone that defines which calendar day a resolution timestamp belongs to. */
  readonly timeZone: string;
  readonly logger: Logger;
  readonly sleep: Sleep;
}): DeliveryFactsProvider {
  const { gateway, logger, sleep } = options;
  const call = (fn: () => Promise<JiraResponse>): Promise<JiraResponse> => withRetry(fn, sleep);

  async function readIssue(
    link: { issueId: string; issueKey: string; role: 'PRIMARY' | 'SUPPORTING' },
    versions: Map<string, Promise<FixVersionFact>>,
  ): Promise<LinkedIssueFact> {
    const unavailable = (reason: IssueUnavailableReason): LinkedIssueFact => ({
      availability: 'UNAVAILABLE',
      issueId: link.issueId,
      issueKey: link.issueKey,
      role: link.role,
      reason,
    });
    try {
      const issue = ensureOk(await call(() => gateway.getIssue('app', link.issueId, ISSUE_FIELDS)));
      const fields = asRecord(issue['fields']);
      const id = str(issue, 'id');
      const key = str(issue, 'key');
      const category = asRecord(asRecord(fields?.['status'])?.['statusCategory']);
      const projectKey = str(asRecord(fields?.['project']) ?? {}, 'key');
      const categoryKey = category === null ? null : str(category, 'key');
      if (
        fields === null ||
        id === null ||
        key === null ||
        categoryKey === null ||
        projectKey === null
      ) {
        throw new Unavailable('FETCH_FAILED');
      }
      const isDone = categoryKey === 'done';
      const statusName = asRecord(fields['status'])?.['name'];

      let resolutionDate: DateOnly | null = null;
      let resolvedAt: IsoInstant | null = null;
      const resolved = fields['resolutiondate'];
      if (typeof resolved === 'string') {
        const instant = jiraTimestampToInstant(resolved);
        const day = instant === null ? null : toDateOnlyInZone(instant, options.timeZone);
        if (!day?.ok) throw new Unavailable('FETCH_FAILED');
        resolutionDate = day.value;
        resolvedAt = instant;
      } else if (resolved !== null && resolved !== undefined) {
        throw new Unavailable('FETCH_FAILED');
      }

      const fixVersions = await resolveVersions(fields['fixVersions'], versions);
      const { open, truncated } = isDone
        ? { open: [] as OpenChildFact[], truncated: false }
        : await readOpenChildren(key, versions);

      const fact: AvailableIssueFact = {
        availability: 'OK',
        issueId: id,
        // The live key wins: an issue that was moved or renamed is still the same issue.
        issueKey: key,
        role: link.role,
        projectKey,
        isDone,
        statusName: typeof statusName === 'string' && statusName.length <= 100 ? statusName : null,
        resolutionDate,
        resolvedAt,
        dueDate: optionalDate(fields, 'duedate'),
        fixVersions,
        openChildCount: open.length,
        openChildren: open,
        childrenTruncated: truncated,
      };
      return fact;
    } catch (cause) {
      if (cause instanceof Unavailable) return unavailable(cause.reason);
      logger.error('jira.facts_issue_failed', { issueId: link.issueId });
      return unavailable('FETCH_FAILED');
    }
  }

  function versionOf(
    id: string,
    versions: Map<string, Promise<FixVersionFact>>,
  ): Promise<FixVersionFact> {
    let pending = versions.get(id);
    if (pending === undefined) {
      pending = (async () => {
        const body = ensureOk(await call(() => gateway.getVersion('app', id)));
        const name = str(body, 'name');
        if (str(body, 'id') === null || name === null || typeof body['released'] !== 'boolean') {
          throw new Unavailable('FETCH_FAILED');
        }
        return {
          id,
          name,
          released: body['released'],
          releaseDate: optionalDate(body, 'releaseDate'),
        };
      })();
      versions.set(id, pending);
    }
    return pending;
  }

  async function resolveVersions(
    raw: unknown,
    versions: Map<string, Promise<FixVersionFact>>,
  ): Promise<FixVersionFact[]> {
    if (raw === null || raw === undefined) return [];
    if (!Array.isArray(raw)) throw new Unavailable('FETCH_FAILED');
    const ids: string[] = [];
    for (const entry of raw) {
      const id = str(asRecord(entry) ?? {}, 'id');
      if (id === null) throw new Unavailable('FETCH_FAILED');
      ids.push(id);
    }
    // The version resource, not the copy embedded in the issue, is the source of the release date.
    return Promise.all(ids.map((id) => versionOf(id, versions)));
  }

  async function readOpenChildren(
    key: string,
    versions: Map<string, Promise<FixVersionFact>>,
  ): Promise<{ open: OpenChildFact[]; truncated: boolean }> {
    // The key comes from Jira, but it is about to be embedded in JQL: accept only the key shape.
    if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(key)) throw new Unavailable('FETCH_FAILED');
    const open: OpenChildFact[] = [];
    let token: string | undefined;
    for (let page = 0; page < MAX_CHILD_PAGES; page += 1) {
      const body = ensureOk(
        await call(() =>
          gateway.searchIssues('app', {
            // `key` was validated as PROJ-123 upstream; quoting keeps the clause a single token.
            jql: `parent = "${key}" AND statusCategory != Done`,
            fields: CHILD_FIELDS,
            maxResults: PAGE_SIZE,
            ...(token === undefined ? {} : { nextPageToken: token }),
          }),
        ),
      );
      const issues = body['issues'];
      if (!Array.isArray(issues)) throw new Unavailable('FETCH_FAILED');
      for (const entry of issues) {
        const record = asRecord(entry);
        const childKey = record === null ? null : str(record, 'key');
        const fields = record === null ? null : asRecord(record['fields']);
        if (childKey === null || fields === null) throw new Unavailable('FETCH_FAILED');
        open.push({
          issueKey: childKey,
          dueDate: optionalDate(fields, 'duedate'),
          // Sprint dates need the Agile API and a discovered field id: not read in this build.
          sprintEndDate: null,
          fixVersions: await resolveVersions(fields['fixVersions'], versions),
        });
      }
      const next = body['nextPageToken'];
      if (body['isLast'] === true || typeof next !== 'string' || next.length === 0) {
        return { open, truncated: false };
      }
      token = next;
    }
    return { open, truncated: true };
  }

  return {
    async read(links) {
      const fetchedAt = options.now();
      const versions = new Map<string, Promise<FixVersionFact>>();
      const issues: LinkedIssueFact[] = new Array<LinkedIssueFact>(links.length);
      let cursor = 0;
      async function worker(): Promise<void> {
        for (;;) {
          const index = cursor;
          cursor += 1;
          const link = links[index];
          if (link === undefined) return;
          issues[index] = await readIssue(link, versions);
        }
      }
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, links.length) }, worker));
      return { outcome: 'AVAILABLE', fetchedAt, issues, throughput: null };
    },
  };
}
