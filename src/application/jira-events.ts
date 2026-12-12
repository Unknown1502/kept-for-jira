import { canonicalJson, sha256Hex } from '../domain/shared/hash';
import { parseInstant } from '../domain/shared/dates';
import type { IsoInstant } from '../domain/shared/dates';

/**
 * Jira trigger payloads are untrusted input. This module is the only place they are read: it
 * validates shape, decides relevance and returns a small, versioned, ARR-free contract. Nothing
 * from the raw payload (summary, description, comments, users) is kept.
 *
 * Event names come from the manifest wiring (one function per subscribed event), never from the
 * payload. Verified from the Forge Jira event reference (2026-12-12): issue events carry `issue`,
 * `changelog` (updated only), `selfGenerated`, `timestamp` (epoch ms); version events carry
 * `version` (+ `mergedVersion` on merge). Field names inside `changelog.items` and the `version`
 * object are NOT documented, so they are read defensively and fall back to "relevant".
 */
export const SUBSCRIBED_EVENTS = [
  'avi:jira:updated:issue',
  'avi:jira:deleted:issue',
  'avi:jira:updated:version',
  'avi:jira:released:version',
  'avi:jira:unreleased:version',
  'avi:jira:deleted:version',
  'avi:jira:merged:version',
] as const;
export type SubscribedEvent = (typeof SUBSCRIBED_EVENTS)[number];

export type EventKind = 'ISSUE_UPDATED' | 'ISSUE_DELETED' | 'VERSION_CHANGED';

/** Fields whose change can move a delivery forecast or its identity (what the facts adapter reads). */
const RELEVANT_FIELDS: readonly string[] = [
  'status',
  'resolution',
  'resolutiondate',
  'duedate',
  'fixversions',
  'versions',
  'issueparentassociation',
  'parent',
  'parentlink',
  'epiclink',
  'project',
  'key',
];

export type Relevance =
  'CHANGELOG' | 'ALWAYS' | 'FALLBACK_NO_CHANGELOG' | 'FALLBACK_UNREADABLE_ITEM';

export interface NormalizedEvent {
  readonly v: 1;
  readonly kind: EventKind;
  readonly sourceEvent: SubscribedEvent;
  readonly fingerprint: string;
  readonly issueId: string | null;
  readonly issueKey: string | null;
  readonly projectId: string | null;
  readonly versionId: string | null;
  /** The version merged away (merge events only): it no longer exists, only its target does. */
  readonly mergedVersionId: string | null;
  readonly eventAt: IsoInstant | null;
  readonly changedFields: readonly string[];
  readonly relevance: Relevance;
  readonly selfGenerated: boolean;
}

export type NormalizeOutcome =
  | { readonly kind: 'EVENT'; readonly event: NormalizedEvent }
  | {
      readonly kind: 'IGNORED';
      readonly reason: 'IRRELEVANT_FIELDS' | 'SELF_GENERATED_IRRELEVANT';
    }
  | { readonly kind: 'INVALID'; readonly reason: string };

type Obj = Record<string, unknown>;

function obj(v: unknown): Obj | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : null;
}

/** Jira ids arrive as strings or numbers; only a positive integer is accepted. */
function idOf(v: unknown): string | null {
  const s = typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : v;
  return typeof s === 'string' && /^[1-9]\d{0,18}$/.test(s) ? s : null;
}

const KEY_RE = /^[A-Z][A-Z0-9_]{1,49}-[1-9]\d{0,9}$/;

function normName(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 && v.length <= 100
    ? v.toLowerCase().replace(/[\s_-]+/g, '')
    : null;
}

interface Changes {
  readonly relevant: boolean;
  readonly relevance: Relevance;
  readonly fields: readonly string[];
}

function readChangelog(payload: Obj): Changes {
  const changelog = obj(payload['changelog']);
  const items = changelog?.['items'];
  // Missing or malformed changelog: we cannot tell what changed, so assume it mattered.
  if (changelog === null || !Array.isArray(items)) {
    return { relevant: true, relevance: 'FALLBACK_NO_CHANGELOG', fields: [] };
  }
  const fields: string[] = [];
  let unreadable = false;
  let relevant = false;
  for (const raw of items) {
    const item = obj(raw);
    const name = normName(item?.['fieldId']) ?? normName(item?.['field']);
    if (name === null) {
      unreadable = true;
      continue;
    }
    fields.push(name);
    if (RELEVANT_FIELDS.includes(name)) relevant = true;
  }
  if (unreadable) return { relevant: true, relevance: 'FALLBACK_UNREADABLE_ITEM', fields };
  return { relevant, relevance: 'CHANGELOG', fields };
}

function eventAtOf(payload: Obj): IsoInstant | null {
  const t = payload['timestamp'];
  const ms =
    typeof t === 'number' ? t : typeof t === 'string' && /^\d{10,16}$/.test(t) ? Number(t) : NaN;
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const parsed = parseInstant(new Date(ms).toISOString());
  return parsed.ok ? parsed.value : null;
}

function changelogIdOf(payload: Obj): string | null {
  const id = obj(payload['changelog'])?.['id'];
  return typeof id === 'string' || typeof id === 'number' ? String(id).slice(0, 40) : null;
}

/**
 * @param sourceEvent the manifest-wired event name
 * @param receivedAt  used only to bucket the fingerprint when the payload has neither a
 *                    timestamp nor a changelog id (5-minute buckets)
 */
export function normalizeJiraEvent(
  sourceEvent: SubscribedEvent,
  payload: unknown,
  receivedAt: IsoInstant,
): NormalizeOutcome {
  const p = obj(payload);
  if (p === null) return { kind: 'INVALID', reason: 'PAYLOAD_NOT_AN_OBJECT' };
  const selfGenerated = p['selfGenerated'] === true;
  const eventAt = eventAtOf(p);

  let kind: EventKind;
  let issueId: string | null = null;
  let issueKey: string | null = null;
  let projectId: string | null;
  let versionId: string | null = null;
  let mergedVersionId: string | null = null;
  let changes: Changes = { relevant: true, relevance: 'ALWAYS', fields: [] };

  if (sourceEvent === 'avi:jira:updated:issue' || sourceEvent === 'avi:jira:deleted:issue') {
    kind = sourceEvent === 'avi:jira:updated:issue' ? 'ISSUE_UPDATED' : 'ISSUE_DELETED';
    const issue = obj(p['issue']);
    issueId = idOf(issue?.['id']);
    if (issueId === null) return { kind: 'INVALID', reason: 'ISSUE_ID_MISSING' };
    const key = issue?.['key'];
    issueKey = typeof key === 'string' && KEY_RE.test(key) ? key : null;
    projectId = idOf(obj(obj(issue?.['fields'])?.['project'])?.['id']);
    if (kind === 'ISSUE_UPDATED') {
      changes = readChangelog(p);
      if (!changes.relevant) {
        return {
          kind: 'IGNORED',
          reason: selfGenerated ? 'SELF_GENERATED_IRRELEVANT' : 'IRRELEVANT_FIELDS',
        };
      }
    }
  } else {
    kind = 'VERSION_CHANGED';
    const version = obj(p['version']);
    versionId = idOf(version?.['id']);
    if (versionId === null) return { kind: 'INVALID', reason: 'VERSION_ID_MISSING' };
    projectId = idOf(version?.['projectId']);
    mergedVersionId = idOf(obj(p['mergedVersion'])?.['id']);
  }

  const changelogId = changelogIdOf(p);
  const bucket =
    eventAt === null && changelogId === null ? Math.floor(Date.parse(receivedAt) / 300_000) : null;
  const fingerprint = sha256Hex(
    canonicalJson({
      v: 1,
      e: sourceEvent,
      i: issueId,
      ver: versionId,
      m: mergedVersionId,
      c: changelogId,
      t: eventAt,
      b: bucket,
    }),
  );
  return {
    kind: 'EVENT',
    event: {
      v: 1,
      kind,
      sourceEvent,
      fingerprint,
      issueId,
      issueKey,
      projectId,
      versionId,
      mergedVersionId,
      eventAt,
      changedFields: [...new Set(changes.fields)].sort(),
      relevance: changes.relevance,
      selfGenerated,
    },
  };
}

/** Parses the stored/queued normalised event again. Never trusts the database blindly either. */
export function parseNormalizedEvent(json: string): NormalizedEvent | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  const o = obj(raw);
  if (o?.['v'] !== 1) return null;
  const kinds: readonly EventKind[] = ['ISSUE_UPDATED', 'ISSUE_DELETED', 'VERSION_CHANGED'];
  const kind = kinds.find((k) => k === o['kind']);
  const source = SUBSCRIBED_EVENTS.find((e) => e === o['sourceEvent']);
  const fp = o['fingerprint'];
  if (
    kind === undefined ||
    source === undefined ||
    typeof fp !== 'string' ||
    !/^[0-9a-f]{64}$/.test(fp)
  ) {
    return null;
  }
  const issueId = o['issueId'] === null ? null : idOf(o['issueId']);
  const versionId = o['versionId'] === null ? null : idOf(o['versionId']);
  if (
    (kind !== 'VERSION_CHANGED' && issueId === null) ||
    (kind === 'VERSION_CHANGED' && versionId === null)
  ) {
    return null;
  }
  const eventAt = typeof o['eventAt'] === 'string' ? parseInstant(o['eventAt']) : null;
  return {
    v: 1,
    kind,
    sourceEvent: source,
    fingerprint: fp,
    issueId,
    issueKey:
      typeof o['issueKey'] === 'string' && KEY_RE.test(o['issueKey']) ? o['issueKey'] : null,
    projectId: o['projectId'] === null ? null : idOf(o['projectId']),
    versionId,
    mergedVersionId: o['mergedVersionId'] === null ? null : idOf(o['mergedVersionId']),
    eventAt: eventAt?.ok === true ? eventAt.value : null,
    changedFields: Array.isArray(o['changedFields'])
      ? o['changedFields'].filter((f): f is string => typeof f === 'string').slice(0, 50)
      : [],
    relevance: 'CHANGELOG',
    selfGenerated: o['selfGenerated'] === true,
  };
}
