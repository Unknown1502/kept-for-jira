import { describe, expect, it } from 'vitest';

import {
  normalizeJiraEvent,
  parseNormalizedEvent,
  SUBSCRIBED_EVENTS,
} from '../../../src/application/jira-events';
import type { NormalizedEvent } from '../../../src/application/jira-events';
import { instant } from '../../helpers/builders';

const NOW = instant('2026-12-12T10:00:00.000Z');
const issue = (over: Record<string, unknown> = {}) => ({ id: '10001', key: 'PLAT-12', ...over });
const update = (items: unknown, extra: Record<string, unknown> = {}) => ({
  issue: issue(),
  changelog: { id: '555', items },
  timestamp: '1797070800000',
  selfGenerated: false,
  ...extra,
});
const normalize = (e: (typeof SUBSCRIBED_EVENTS)[number], p: unknown) =>
  normalizeJiraEvent(e, p, NOW);
const event = (e: (typeof SUBSCRIBED_EVENTS)[number], p: unknown): NormalizedEvent => {
  const r = normalize(e, p);
  if (r.kind !== 'EVENT') throw new Error(`expected EVENT, got ${r.kind}`);
  return r.event;
};

describe('issue updates: relevance by changelog', () => {
  it.each([
    'status',
    'resolution',
    'duedate',
    'fixVersions',
    'Fix Version',
    'versions',
    'IssueParentAssociation',
    'parent',
    'project',
  ])('a change to %s is relevant', (field) => {
    const f = field === 'Fix Version' ? 'fixVersions' : field;
    const e = event(
      'avi:jira:updated:issue',
      update([{ field: f, fromString: 'a', toString: 'b' }]),
    );
    expect(e.kind).toBe('ISSUE_UPDATED');
    expect(e.issueId).toBe('10001');
    expect(e.issueKey).toBe('PLAT-12');
    expect(e.relevance).toBe('CHANGELOG');
  });

  it('reads fieldId when field is absent', () => {
    expect(event('avi:jira:updated:issue', update([{ fieldId: 'duedate' }])).changedFields).toEqual(
      ['duedate'],
    );
  });

  it.each(['summary', 'description', 'priority', 'labels', 'assignee', 'Sprint', 'comment'])(
    'a change to %s alone is ignored',
    (field) => {
      expect(normalize('avi:jira:updated:issue', update([{ field }]))).toEqual({
        kind: 'IGNORED',
        reason: 'IRRELEVANT_FIELDS',
      });
    },
  );

  it('one relevant item among irrelevant ones is enough; only names are kept', () => {
    const e = event(
      'avi:jira:updated:issue',
      update([{ field: 'summary', toString: 'SECRET TITLE' }, { field: 'duedate' }]),
    );
    expect(e.changedFields).toEqual(['duedate', 'summary']);
    expect(JSON.stringify(e)).not.toContain('SECRET TITLE');
  });

  it('an empty changelog is irrelevant', () => {
    expect(normalize('avi:jira:updated:issue', update([])).kind).toBe('IGNORED');
  });

  it.each([
    ['no changelog', { issue: issue(), timestamp: '1797070800000' }],
    ['changelog not an object', { issue: issue(), changelog: 'x', timestamp: '1797070800000' }],
    [
      'items not an array',
      { issue: issue(), changelog: { items: 'x' }, timestamp: '1797070800000' },
    ],
  ])('%s falls back to RELEVANT (never silently dropped)', (_n, payload) => {
    expect(event('avi:jira:updated:issue', payload).relevance).toBe('FALLBACK_NO_CHANGELOG');
  });

  it('an unreadable changelog item falls back to relevant', () => {
    expect(event('avi:jira:updated:issue', update([{ weird: true }])).relevance).toBe(
      'FALLBACK_UNREADABLE_ITEM',
    );
  });
});

describe('self-generated events are inspected, not blindly dropped', () => {
  it('self-generated with irrelevant fields is ignored (the property-write loop breaker)', () => {
    expect(
      normalize('avi:jira:updated:issue', update([{ field: 'comment' }], { selfGenerated: true })),
    ).toEqual({
      kind: 'IGNORED',
      reason: 'SELF_GENERATED_IRRELEVANT',
    });
    // an entity-property write that shows up with an empty changelog also ends here
    expect(normalize('avi:jira:updated:issue', update([], { selfGenerated: true })).kind).toBe(
      'IGNORED',
    );
  });

  it('self-generated with a relevant field is still processed, and flagged', () => {
    const e = event(
      'avi:jira:updated:issue',
      update([{ field: 'duedate' }], { selfGenerated: true }),
    );
    expect(e.selfGenerated).toBe(true);
  });
});

describe('deletions and versions', () => {
  it('a deleted issue needs only its id and keeps no changelog', () => {
    const e = event('avi:jira:deleted:issue', { issue: { id: 10001 }, timestamp: 1797070800000 });
    expect(e).toMatchObject({ kind: 'ISSUE_DELETED', issueId: '10001', issueKey: null });
  });

  it.each(SUBSCRIBED_EVENTS.filter((e) => e.endsWith(':version')))(
    '%s maps the version id',
    (name) => {
      const e = event(name, {
        version: { id: '20001', projectId: '10000' },
        timestamp: '1797070800000',
      });
      expect(e).toMatchObject({
        kind: 'VERSION_CHANGED',
        versionId: '20001',
        projectId: '10000',
        issueId: null,
      });
    },
  );

  it('a merge records the version merged away', () => {
    const e = event('avi:jira:merged:version', {
      version: { id: '20001' },
      mergedVersion: { id: '20002' },
      timestamp: '1797070800000',
    });
    expect(e.mergedVersionId).toBe('20002');
  });
});

describe('malformed payloads are INVALID, never throw', () => {
  it.each([
    ['avi:jira:updated:issue', null],
    ['avi:jira:updated:issue', 'x'],
    ['avi:jira:updated:issue', []],
    ['avi:jira:updated:issue', { issue: {} }],
    ['avi:jira:updated:issue', { issue: { id: 'abc' } }],
    ['avi:jira:updated:issue', { issue: { id: '0' } }],
    ['avi:jira:deleted:issue', { issue: { id: '1; DROP' } }],
    ['avi:jira:released:version', {}],
    ['avi:jira:released:version', { version: { id: '-1' } }],
  ] as const)('%s %j', (name, payload) => {
    expect(normalize(name, payload).kind).toBe('INVALID');
  });
});

describe('fingerprint', () => {
  const base = update([{ field: 'duedate' }]);
  const fp = (name: (typeof SUBSCRIBED_EVENTS)[number], p: unknown) => event(name, p).fingerprint;

  it('is deterministic: the same logical event always has the same fingerprint', () => {
    expect(fp('avi:jira:updated:issue', base)).toBe(
      fp('avi:jira:updated:issue', structuredClone(base)),
    );
    expect(fp('avi:jira:updated:issue', base)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('differs per changelog, timestamp, issue, version and event name', () => {
    const f = fp('avi:jira:updated:issue', base);
    expect(
      fp(
        'avi:jira:updated:issue',
        update([{ field: 'duedate' }], { changelog: { id: '556', items: [{ field: 'duedate' }] } }),
      ),
    ).not.toBe(f);
    expect(
      fp('avi:jira:updated:issue', update([{ field: 'duedate' }], { timestamp: '1797070900000' })),
    ).not.toBe(f);
    expect(
      fp(
        'avi:jira:updated:issue',
        update([{ field: 'duedate' }], { issue: issue({ id: '10002' }) }),
      ),
    ).not.toBe(f);
    const v = { version: { id: '1' }, timestamp: '1' + '0'.repeat(12) };
    expect(fp('avi:jira:released:version', v)).not.toBe(fp('avi:jira:unreleased:version', v));
    expect(fp('avi:jira:released:version', v)).not.toBe(
      fp('avi:jira:released:version', { ...v, version: { id: '2' } }),
    );
  });

  it('is independent of selfGenerated and of fields we do not read', () => {
    expect(fp('avi:jira:updated:issue', { ...base, atlassianId: 'x', extra: 1 })).toBe(
      fp('avi:jira:updated:issue', base),
    );
  });

  it('without timestamp or changelog id it buckets by receive time (5 minutes)', () => {
    const bare = { issue: issue() };
    const a = normalizeJiraEvent(
      'avi:jira:updated:issue',
      bare,
      instant('2026-12-12T10:00:10.000Z'),
    );
    const b = normalizeJiraEvent(
      'avi:jira:updated:issue',
      bare,
      instant('2026-12-12T10:04:00.000Z'),
    );
    const c = normalizeJiraEvent(
      'avi:jira:updated:issue',
      bare,
      instant('2026-12-12T10:06:00.000Z'),
    );
    expect(
      a.kind === 'EVENT' &&
        b.kind === 'EVENT' &&
        c.kind === 'EVENT' &&
        a.event.fingerprint === b.event.fingerprint,
    ).toBe(true);
    expect(
      a.kind === 'EVENT' && c.kind === 'EVENT' && a.event.fingerprint !== c.event.fingerprint,
    ).toBe(true);
  });
});

describe('parseNormalizedEvent re-validates what is stored or queued', () => {
  it('round-trips a normalised event', () => {
    const e = event('avi:jira:updated:issue', update([{ field: 'duedate' }]));
    expect(parseNormalizedEvent(JSON.stringify(e))).toMatchObject({
      issueId: '10001',
      fingerprint: e.fingerprint,
    });
  });

  it.each([
    'not json',
    '{}',
    '{"v":2}',
    JSON.stringify({
      v: 1,
      kind: 'ISSUE_UPDATED',
      sourceEvent: 'avi:jira:updated:issue',
      fingerprint: 'zz',
      issueId: '1',
    }),
    JSON.stringify({
      v: 1,
      kind: 'EVIL',
      sourceEvent: 'avi:jira:updated:issue',
      fingerprint: 'a'.repeat(64),
      issueId: '1',
    }),
    JSON.stringify({
      v: 1,
      kind: 'ISSUE_UPDATED',
      sourceEvent: 'avi:jira:updated:issue',
      fingerprint: 'a'.repeat(64),
      issueId: null,
    }),
  ])('rejects %s', (json) => {
    expect(parseNormalizedEvent(json)).toBeNull();
  });
});
