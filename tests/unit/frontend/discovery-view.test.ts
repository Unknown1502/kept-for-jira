import { describe, expect, it } from 'vitest';

import type { DiscoveryCandidate, DiscoveryInbox } from '../../../src/application/discovery';
import { parseDiscoveryRules } from '../../../src/application/discovery-rules';
import { NBSP } from '../../../src/application/presentation/format';
import type { DateOnly } from '../../../src/domain/shared/dates';
import {
  canApprove,
  canDecline,
  canReopen,
  dateText,
  filterCandidates,
  filterCount,
  FILTERS,
  inboxSummary,
  missingText,
  prefillForm,
  rejectProblem,
  rulesForm,
  rulesPayload,
  statusText,
} from '../../../src/frontend/discovery-view';
import { EMPTY_FORM } from '../../../src/frontend/view-model';

function candidate(overrides: Partial<DiscoveryCandidate> = {}): DiscoveryCandidate {
  return {
    issueId: '10050',
    issueKey: 'PLAT-50',
    summary: 'SSO for the Northwind rollout',
    projectKey: 'PLAT',
    issueType: 'Epic',
    statusName: 'In Progress',
    assigneeName: null,
    fixVersions: [],
    jiraDueDate: '2027-01-15',
    customerReference: 'Northwind',
    contractDate: '2027-02-28' as DateOnly,
    contractDateUnreadable: false,
    reasons: ['Has the label customer-commitment'],
    missing: [],
    status: 'NEW',
    trackedBy: [],
    decision: null,
    updatedAt: null,
    ...overrides,
  };
}

const ALL_STATUSES = [
  'NEW',
  'NEEDS_REVIEW',
  'APPROVING',
  'APPROVED',
  'ALREADY_TRACKED',
  'REJECTED',
  'DISMISSED',
] as const;

describe('discovery inbox wording and choices', () => {
  it('pre-fills only from mapped fields and never copies the Jira due date', () => {
    expect(prefillForm(candidate())).toEqual({
      ...EMPTY_FORM,
      customerName: 'Northwind',
      title: 'SSO for the Northwind rollout',
      dueDate: '2027-02-28',
    });
    const bare = prefillForm(candidate({ customerReference: null, contractDate: null }));
    expect(bare.customerName).toBe('');
    expect(bare.dueDate).toBe('');
    expect(bare.arr).toBe('');
    expect(bare.ownerAccountId).toBe('');
  });

  it('says what Jira lacks, and that the editor supplies it', () => {
    expect(missingText(candidate())).toBeNull();
    expect(missingText(candidate({ missing: ['CUSTOMER'] }))).toBe(
      'Jira has no customer: you enter it when approving.',
    );
    expect(
      missingText(
        candidate({ missing: ['CUSTOMER', 'CONTRACT_DATE'], contractDateUnreadable: true }),
      ),
    ).toBe('Jira has no customer or a readable contract date: you enter them when approving.');
  });

  it('gives every status a word, and filters partition the list', () => {
    const list = ALL_STATUSES.map((status, n) =>
      candidate({ status, issueId: String(n), issueKey: `PLAT-${String(n + 1)}` }),
    );
    for (const s of ALL_STATUSES) expect(statusText(s).text).not.toBe('');
    const parts = FILTERS.filter((f) => f.value !== 'ALL').map((f) => filterCount(list, f.value));
    expect(parts.reduce((a, b) => a + b, 0)).toBe(list.length);
    expect(filterCandidates(list, 'ALL')).toHaveLength(list.length);
    expect(filterCandidates(list, 'OPEN').map((c) => c.status)).toEqual([
      'NEW',
      'NEEDS_REVIEW',
      'APPROVING',
    ]);
  });

  it('offers only the actions the server allows for each status', () => {
    const offered = ALL_STATUSES.map((status) => {
      const c = candidate({ status });
      return [status, canApprove(c), canDecline(c), canReopen(c)];
    });
    expect(offered).toEqual([
      ['NEW', true, true, false],
      ['NEEDS_REVIEW', true, true, false],
      ['APPROVING', false, false, false],
      ['APPROVED', false, false, false],
      ['ALREADY_TRACKED', false, false, false],
      ['REJECTED', true, false, true],
      ['DISMISSED', true, false, true],
    ]);
  });

  it('asks for a reason to reject, as the server does', () => {
    expect(rejectProblem('')).not.toBeNull();
    expect(rejectProblem('  no ')).not.toBeNull();
    expect(rejectProblem('Internal tooling only')).toBeNull();
    expect(rejectProblem('x'.repeat(501))).not.toBeNull();
  });

  it('words dates as the rest of Kept does, and shows anything unreadable as sent', () => {
    expect(dateText('2027-02-28')).toBe(`Feb${NBSP}28, 2027`);
    expect(dateText(null)).toBeNull();
    expect(dateText('soon')).toBe('soon');
  });

  it('summarises the inbox, mentioning when Jira has more', () => {
    const inbox: DiscoveryInbox = {
      state: 'READY',
      rules: [],
      message: null,
      generatedAt: '2026-12-12T12:00:00.000Z',
      candidates: [candidate(), candidate({ status: 'APPROVED', issueId: '2' })],
      more: false,
      canConfigure: false,
    };
    expect(inboxSummary(inbox)).toBe('1 to review of 2 matching Jira issues.');
    expect(inboxSummary({ ...inbox, more: true })).toMatch(/Jira has more/);
  });
});

describe('discovery rules form (Settings)', () => {
  it('round-trips stored rules, and its payload passes the server validator', () => {
    const stored = {
      enabled: true,
      label: 'customer-commitment',
      projectKeys: ['PLAT', 'MOBILE'],
      issueTypes: ['Epic'],
      contractDateField: 'customfield_10050',
      customerField: null,
      jql: null,
    };
    const payload = rulesPayload(rulesForm(stored));
    expect(payload).toEqual(stored);
    expect(parseDiscoveryRules(payload)).toEqual({ ok: true, value: stored });
  });

  it('starts empty and switched off, and trims, splits and upper-cases what is typed', () => {
    expect(rulesPayload(rulesForm(null))).toEqual({
      enabled: false,
      label: null,
      projectKeys: [],
      issueTypes: [],
      contractDateField: null,
      customerField: null,
      jql: null,
    });
    const payload = rulesPayload({
      enabled: true,
      label: '  customer-commitment ',
      projectKeys: 'plat, , mobile',
      issueTypes: 'Epic,  Story ',
      contractDateField: ' ',
      customerField: 'customfield_10051',
      jql: ' component = Billing ',
    });
    expect(payload).toMatchObject({
      label: 'customer-commitment',
      projectKeys: ['PLAT', 'MOBILE'],
      issueTypes: ['Epic', 'Story'],
      contractDateField: null,
      jql: 'component = Billing',
    });
  });
});
