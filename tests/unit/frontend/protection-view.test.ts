import { describe, expect, it } from 'vitest';

import type { ProtectionCenterView } from '../../../src/application/protection-center';
import type {
  ProtectionAction,
  ProtectionCategory,
  ProtectionSeverity,
} from '../../../src/application/protection-actions';
import {
  areaProblems,
  emptyState,
  filterActions,
  filterCounts,
  FILTERS,
  freshnessText,
  matchesFilter,
  severityTone,
} from '../../../src/frontend/protection-view';
import type { DateOnly } from '../../../src/domain/shared/dates';
import { formatDate } from '../../../src/application/presentation/format';

function action(
  id: string,
  category: ProtectionCategory,
  severity: ProtectionSeverity,
  over: Partial<ProtectionAction> = {},
): ProtectionAction {
  return {
    id,
    category,
    severity,
    rank: 1,
    rankReason: '',
    title: id,
    explanation: '',
    recommendation: '',
    note: null,
    promises: [],
    issueKeys: [],
    owners: [],
    evidenceAt: null,
    evidenceOn: null,
    freshness: 'TODAY',
    target: { kind: 'settings', label: 'Open Settings' },
    ...over,
  };
}

const view = (over: Partial<ProtectionCenterView> = {}): ProtectionCenterView => ({
  generatedOn: '2026-12-18' as DateOnly,
  canEdit: false,
  tracked: 3,
  open: 3,
  lastEvaluatedAt: '2026-12-18T09:00:00.000Z' as ProtectionCenterView['lastEvaluatedAt'],
  lastEvaluatedOn: '2026-12-18' as DateOnly,
  actions: [],
  coverage: [
    { key: 'FORECASTS', label: 'Stored forecasts', state: 'EVALUATED', note: 'ok' },
    { key: 'JIRA_EVIDENCE', label: 'Jira delivery evidence', state: 'EVALUATED', note: 'ok' },
  ],
  ...over,
});

const all = [
  action('r', 'PROMISE_RISK', 'CRITICAL'),
  action('u', 'UNOWNED_WORK', 'HIGH'),
  action('w', 'WEAK_EVIDENCE', 'LOW'),
  action('a', 'PENDING_ACCEPTANCE', 'MEDIUM'),
  action('d', 'FORECAST_DETERIORATION', 'MEDIUM'),
  action('c', 'CONFIGURATION', 'HIGH'),
];

describe('filters', () => {
  it('offers the five views in order', () => {
    expect(FILTERS.map((f) => f.label)).toEqual([
      'All actions',
      'Critical',
      'Needs attention',
      'Evidence gaps',
      'Customer follow-up',
    ]);
  });

  it('puts every action in All, critical ones in Critical, and High or Medium in Needs attention', () => {
    expect(filterActions(all, 'ALL')).toHaveLength(6);
    expect(filterActions(all, 'CRITICAL').map((a) => a.id)).toEqual(['r']);
    expect(filterActions(all, 'ATTENTION').map((a) => a.id)).toEqual(['u', 'a', 'd', 'c']);
  });

  it('evidence gaps are unowned work and weak evidence; customer follow-up is acceptance', () => {
    expect(filterActions(all, 'EVIDENCE').map((a) => a.id)).toEqual(['u', 'w']);
    expect(filterActions(all, 'CUSTOMER').map((a) => a.id)).toEqual(['a']);
  });

  it('counts each view from the same rule the filter uses', () => {
    const counts = filterCounts(all);
    for (const f of FILTERS) {
      expect(counts[f.key]).toBe(all.filter((a) => matchesFilter(a, f.key)).length);
    }
    expect(counts.ALL).toBe(6);
  });

  it('keeps the server order inside a view', () => {
    expect(filterActions([...all].reverse(), 'ALL').map((a) => a.id)).toEqual(
      [...all].reverse().map((a) => a.id),
    );
  });
});

describe('empty and partial states', () => {
  it('no commitments at all is not reported as all clear', () => {
    expect(emptyState(view({ tracked: 0, open: 0 }), 'ALL')).toEqual({
      title: 'No commitments are recorded yet.',
      detail: 'Record a promise to a customer and Kept will show here what needs protecting.',
    });
  });

  it('with nothing to do it says so, with coverage and the last evaluation', () => {
    const s = emptyState(view(), 'ALL');
    expect(s.title).toBe('No immediate promise protection actions.');
    expect(s.detail).toContain('3 open promises');
    expect(s.detail).toContain(formatDate('2026-12-18' as DateOnly));
  });

  it('never calls an unreadable area clean', () => {
    const s = emptyState(
      view({
        coverage: [
          { key: 'FORECASTS', label: 'Stored forecasts', state: 'EVALUATED', note: 'ok' },
          {
            key: 'JIRA_EVIDENCE',
            label: 'Jira delivery evidence',
            state: 'UNAVAILABLE',
            note: 'Unable to evaluate this area.',
          },
        ],
      }),
      'ALL',
    );
    expect(s.title).not.toBe('No immediate promise protection actions.');
    expect(s.detail).toContain('Jira delivery evidence');
    expect(s.detail).toContain('Unable to evaluate this area.');
  });

  it('a view with no members while others have some says only that view is empty', () => {
    const s = emptyState(view({ actions: [action('r', 'PROMISE_RISK', 'CRITICAL')] }), 'CUSTOMER');
    expect(s.title).toBe('Nothing in this view.');
  });

  it('lists the areas that were not fully evaluated', () => {
    const problems = areaProblems(
      view({
        coverage: [
          { key: 'FORECASTS', label: 'Stored forecasts', state: 'EVALUATED', note: 'ok' },
          { key: 'SETUP', label: 'Setup', state: 'PARTIAL', note: 'Only admins.' },
          { key: 'ACCEPTANCE', label: 'Customer acceptance', state: 'UNAVAILABLE', note: 'x' },
        ],
      }),
    );
    expect(problems.map((p) => p.key)).toEqual(['SETUP', 'ACCEPTANCE']);
  });
});

describe('wording', () => {
  it('words freshness from the evidence day, never a guess', () => {
    expect(
      freshnessText(
        action('a', 'PROMISE_RISK', 'LOW', {
          freshness: 'TODAY',
          evidenceOn: '2026-12-18' as DateOnly,
        }),
      ),
    ).toBe('Evaluated today');
    expect(
      freshnessText(
        action('a', 'PROMISE_RISK', 'LOW', {
          freshness: 'EARLIER',
          evidenceOn: '2026-12-14' as DateOnly,
        }),
      ),
    ).toBe(`Last evaluated ${formatDate('2026-12-14' as DateOnly)}`);
    expect(freshnessText(action('a', 'PROMISE_RISK', 'LOW', { freshness: 'NOT_EVALUATED' }))).toBe(
      'Not evaluated yet',
    );
    expect(
      freshnessText(action('a', 'CONFIGURATION', 'LOW', { freshness: 'NOT_APPLICABLE' })),
    ).toBe('');
  });

  it('gives each severity a word and a tone, so colour is never the only signal', () => {
    expect(severityTone('CRITICAL')).toEqual({ label: 'Critical', tone: 'danger' });
    expect(severityTone('HIGH')).toEqual({ label: 'High', tone: 'warning' });
    expect(severityTone('MEDIUM')).toEqual({ label: 'Medium', tone: 'info' });
    expect(severityTone('LOW')).toEqual({ label: 'Low', tone: 'neutral' });
  });
});
