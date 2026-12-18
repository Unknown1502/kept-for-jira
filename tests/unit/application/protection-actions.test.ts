import { describe, expect, it } from 'vitest';

import { rankProtectionActions } from '../../../src/application/protection-actions';
import type {
  ProtectionAction,
  ProtectionInput,
  ProtectionPromise,
} from '../../../src/application/protection-actions';
import type { EvidenceFlag, EvidenceFlagKind } from '../../../src/domain/forecast/evidence-quality';
import { analyseDrift } from '../../../src/domain/forecast/forecast-drift';
import type { DriftPoint } from '../../../src/domain/forecast/forecast-drift';
import type { EvaluationStatus } from '../../../src/domain/forecast/forecast.types';
import type { DateOnly, IsoInstant } from '../../../src/domain/shared/dates';

const TODAY = '2026-12-18' as DateOnly;
const NOW = '2026-12-18T09:00:00.000Z' as IsoInstant;

function promise(over: Partial<ProtectionPromise> & { id: string }): ProtectionPromise {
  return {
    reference: over.id.toUpperCase(),
    customerName: 'Customer',
    title: `Promise ${over.id}`,
    ownerAccountId: 'acct-owner-1',
    dueDate: '2027-06-30' as DateOnly,
    lifecycle: 'ACTIVE',
    status: 'ON_TRACK',
    slackDays: 40,
    forecastDate: '2027-05-20' as DateOnly,
    evaluatedAt: NOW,
    evaluatedOn: TODAY,
    unknownDetail: null,
    issueKeys: ['PLAT-1'],
    releaseDrivers: [],
    drift: null,
    acceptance: 'NOT_REQUESTED',
    evidence: { state: 'CHECKED', flags: [] },
    ...over,
  };
}

function input(
  promises: readonly ProtectionPromise[],
  extra: Partial<ProtectionInput> = {},
): ProtectionInput {
  return {
    today: TODAY,
    riskMarginDays: 7,
    unplannedWindowDays: 90,
    promises,
    configGaps: [],
    ...extra,
  };
}

function flag(kind: EvidenceFlagKind, issueKey: string, value: string = kind): EvidenceFlag {
  return {
    kind,
    issueId: `id-${issueKey}`,
    issueKey,
    role: 'PRIMARY',
    title: kind,
    detail: `${kind} detail`,
    value,
    lastUpdated: null,
    why: 'why',
  };
}

function drift(points: readonly [string, string, EvaluationStatus][]) {
  return analyseDrift(
    points.map(([at, forecast, status]): DriftPoint => ({
      at: `${at}T09:00:00.000Z` as IsoInstant,
      forecastDate: forecast as DateOnly,
      status,
      clamped: false,
    })),
  );
}

const byCategory = (actions: readonly ProtectionAction[], category: ProtectionAction['category']) =>
  actions.filter((a) => a.category === category);

describe('promise risk', () => {
  it('ranks a breached and an at-risk promise as CRITICAL, with the contract date in the reason', () => {
    const actions = rankProtectionActions(
      input([
        promise({ id: 'a', status: 'BREACHED', slackDays: -10, dueDate: '2026-12-08' as DateOnly }),
        promise({ id: 'b', status: 'AT_RISK', slackDays: -5 }),
      ]),
    );
    const risk = byCategory(actions, 'PROMISE_RISK');
    expect(risk.map((a) => a.severity)).toEqual(['CRITICAL', 'CRITICAL']);
    expect(risk[0]?.promises[0]?.id).toBe('a');
    expect(risk[0]?.explanation).toContain('passed');
    expect(risk[1]?.explanation).toContain('5 days after');
  });

  it('puts a promise inside the risk margin at MEDIUM, and one that cannot be evaluated at HIGH', () => {
    const actions = rankProtectionActions(
      input([
        promise({ id: 'w', status: 'WATCH', slackDays: 3 }),
        promise({
          id: 'u',
          status: 'UNKNOWN',
          slackDays: null,
          forecastDate: null,
          unknownDetail: 'Jira did not answer',
        }),
        promise({
          id: 'n',
          status: null,
          slackDays: null,
          forecastDate: null,
          evaluatedAt: null,
          evaluatedOn: null,
        }),
      ]),
    );
    const sev = (id: string) => actions.find((a) => a.promises[0]?.id === id)?.severity;
    expect(sev('w')).toBe('MEDIUM');
    expect(sev('u')).toBe('HIGH');
    expect(sev('n')).toBe('HIGH');
    expect(actions.find((a) => a.promises[0]?.id === 'u')?.explanation).toContain(
      'Jira did not answer',
    );
    expect(actions.find((a) => a.promises[0]?.id === 'n')?.freshness).toBe('NOT_EVALUATED');
  });

  it('raises nothing for an on-track promise far from its date', () => {
    expect(
      rankProtectionActions(input([promise({ id: 'ok', dueDate: '2028-01-01' as DateOnly })])),
    ).toEqual([]);
  });

  it('ignores delivered promises that are accepted', () => {
    const actions = rankProtectionActions(
      input([
        promise({
          id: 'd',
          lifecycle: 'DELIVERED_PENDING_ACCEPTANCE',
          status: 'DELIVERED',
          acceptance: 'ACCEPTED',
        }),
      ]),
    );
    expect(actions).toEqual([]);
  });
});

describe('unowned delivery work', () => {
  it('raises ONE action for a shared unassigned issue and lists every promise it supports', () => {
    const shared = [flag('UNASSIGNED', 'PLAT-9')];
    const actions = rankProtectionActions(
      input([
        promise({ id: 'a', issueKeys: ['PLAT-9'], evidence: { state: 'CHECKED', flags: shared } }),
        promise({
          id: 'b',
          customerName: 'Other',
          issueKeys: ['PLAT-9'],
          evidence: { state: 'CHECKED', flags: shared },
        }),
      ]),
    );
    const unowned = byCategory(actions, 'UNOWNED_WORK');
    expect(unowned).toHaveLength(1);
    expect(unowned[0]?.promises.map((p) => p.id).sort()).toEqual(['a', 'b']);
    expect(unowned[0]?.issueKeys).toEqual(['PLAT-9']);
    expect(unowned[0]?.target).toMatchObject({ kind: 'jira-issue', issueKey: 'PLAT-9' });
  });

  it('is HIGH when any affected promise is at risk or in the margin, otherwise MEDIUM', () => {
    const f = [flag('UNASSIGNED', 'PLAT-9')];
    const calm = rankProtectionActions(
      input([
        promise({ id: 'a', issueKeys: ['PLAT-9'], evidence: { state: 'CHECKED', flags: f } }),
      ]),
    );
    expect(byCategory(calm, 'UNOWNED_WORK')[0]?.severity).toBe('MEDIUM');
    const hot = rankProtectionActions(
      input([
        promise({ id: 'a', issueKeys: ['PLAT-9'], evidence: { state: 'CHECKED', flags: f } }),
        promise({
          id: 'b',
          status: 'WATCH',
          slackDays: 2,
          issueKeys: ['PLAT-9'],
          evidence: { state: 'CHECKED', flags: f },
        }),
      ]),
    );
    expect(byCategory(hot, 'UNOWNED_WORK')[0]?.severity).toBe('HIGH');
  });

  it('raises nothing for work that was not checked, and never reads that as healthy', () => {
    const actions = rankProtectionActions(
      input([promise({ id: 'a', evidence: { state: 'NOT_CHECKED', flags: [] } })]),
    );
    expect(byCategory(actions, 'UNOWNED_WORK')).toEqual([]);
  });
});

describe('weak delivery evidence', () => {
  it('combines the non-owner flags of one issue into one action and leaves the assignee to its own action', () => {
    const flags = [
      flag('UNASSIGNED', 'PLAT-3'),
      flag('NO_FIX_VERSION', 'PLAT-3', 'No fix version'),
      flag('STALE', 'PLAT-3', '20 days since the last update'),
    ];
    const actions = rankProtectionActions(
      input([promise({ id: 'a', issueKeys: ['PLAT-3'], evidence: { state: 'CHECKED', flags } })]),
    );
    const weak = byCategory(actions, 'WEAK_EVIDENCE');
    expect(weak).toHaveLength(1);
    expect(weak[0]?.explanation).toContain('No fix version');
    expect(weak[0]?.explanation).toContain('20 days since the last update');
    expect(weak[0]?.explanation).not.toContain('UNASSIGNED');
    expect(byCategory(actions, 'UNOWNED_WORK')).toHaveLength(1);
  });

  it('is MEDIUM for a promise that is already in danger and LOW otherwise', () => {
    const f = [flag('RESOLVED_UNRELEASED', 'PLAT-3')];
    const calm = rankProtectionActions(
      input([
        promise({ id: 'a', issueKeys: ['PLAT-3'], evidence: { state: 'CHECKED', flags: f } }),
      ]),
    );
    expect(byCategory(calm, 'WEAK_EVIDENCE')[0]?.severity).toBe('LOW');
    const risky = rankProtectionActions(
      input([
        promise({
          id: 'a',
          status: 'AT_RISK',
          slackDays: -2,
          issueKeys: ['PLAT-3'],
          evidence: { state: 'CHECKED', flags: f },
        }),
      ]),
    );
    expect(byCategory(risky, 'WEAK_EVIDENCE')[0]?.severity).toBe('MEDIUM');
  });

  it('does not raise evidence actions for a promise that is not active', () => {
    const actions = rankProtectionActions(
      input([
        promise({
          id: 'a',
          lifecycle: 'DELIVERED_PENDING_ACCEPTANCE',
          status: 'DELIVERED',
          acceptance: 'ACCEPTED',
          evidence: { state: 'CHECKED', flags: [flag('STALE', 'PLAT-1')] },
        }),
      ]),
    );
    expect(actions).toEqual([]);
  });
});

describe('release dependency', () => {
  const drivers = [{ issueKey: 'PLAT-12', label: '4.2', date: '2027-02-12' as DateOnly }];

  it('shows EVERY promise a threatened release supports, healthy ones too, with their room', () => {
    const actions = rankProtectionActions(
      input([
        promise({ id: 'a', status: 'WATCH', slackDays: 2, releaseDrivers: drivers }),
        promise({
          id: 'b',
          status: 'ON_TRACK',
          slackDays: 60,
          dueDate: '2027-12-31' as DateOnly,
          releaseDrivers: drivers,
        }),
      ]),
    );
    const rel = byCategory(actions, 'RELEASE_DEPENDENCY');
    expect(rel).toHaveLength(1);
    expect(rel[0]?.promises.map((p) => p.id).sort()).toEqual(['a', 'b']);
    expect(rel[0]?.promises.find((p) => p.id === 'b')?.slackDays).toBe(60);
    expect(rel[0]?.target).toEqual({
      kind: 'release',
      projectKey: 'PLAT',
      label: 'Preview a release slip',
    });
    expect(rel[0]?.note).toMatch(/no slip is simulated/i);
    expect(rel[0]?.severity).toBe('MEDIUM');
  });

  it('is HIGH when a supported promise is already at risk', () => {
    const actions = rankProtectionActions(
      input([promise({ id: 'a', status: 'AT_RISK', slackDays: -3, releaseDrivers: drivers })]),
    );
    expect(byCategory(actions, 'RELEASE_DEPENDENCY')[0]?.severity).toBe('HIGH');
  });

  it('raises nothing when every promise on the release is comfortably on track', () => {
    const actions = rankProtectionActions(
      input([promise({ id: 'a', dueDate: '2028-01-01' as DateOnly, releaseDrivers: drivers })]),
    );
    expect(byCategory(actions, 'RELEASE_DEPENDENCY')).toEqual([]);
  });

  it('keeps two releases with different dates apart', () => {
    const other = [{ issueKey: 'PLAT-12', label: '4.2', date: '2027-03-01' as DateOnly }];
    const actions = rankProtectionActions(
      input([
        promise({ id: 'a', status: 'WATCH', slackDays: 2, releaseDrivers: drivers }),
        promise({ id: 'b', status: 'WATCH', slackDays: 2, releaseDrivers: other }),
      ]),
    );
    expect(byCategory(actions, 'RELEASE_DEPENDENCY')).toHaveLength(2);
  });
});

describe('forecast deterioration', () => {
  const later = drift([
    ['2026-12-01', '2027-04-01', 'ON_TRACK'],
    ['2026-12-10', '2027-04-20', 'ON_TRACK'],
  ]);

  it('flags a forecast that has moved later', () => {
    const actions = rankProtectionActions(input([promise({ id: 'a', drift: later })]));
    const d = byCategory(actions, 'FORECAST_DETERIORATION');
    expect(d).toHaveLength(1);
    expect(d[0]?.severity).toBe('MEDIUM');
    expect(d[0]?.explanation).toContain('19 days later');
  });

  it('does not count repeated evaluations with the same date as drift', () => {
    const flat = drift([
      ['2026-12-01', '2027-04-01', 'ON_TRACK'],
      ['2026-12-02', '2027-04-01', 'ON_TRACK'],
      ['2026-12-03', '2027-04-01', 'ON_TRACK'],
    ]);
    expect(
      byCategory(
        rankProtectionActions(input([promise({ id: 'a', drift: flat })])),
        'FORECAST_DETERIORATION',
      ),
    ).toEqual([]);
  });

  it('does not flag a forecast that moved earlier, or too little history', () => {
    const earlier = drift([
      ['2026-12-01', '2027-04-20', 'ON_TRACK'],
      ['2026-12-10', '2027-04-01', 'ON_TRACK'],
    ]);
    const single = drift([['2026-12-01', '2027-04-20', 'ON_TRACK']]);
    for (const d of [earlier, single, null]) {
      expect(
        byCategory(
          rankProtectionActions(input([promise({ id: 'a', drift: d })])),
          'FORECAST_DETERIORATION',
        ),
      ).toEqual([]);
    }
  });

  it('flags a worse risk state even when the date barely moved', () => {
    const worse = drift([
      ['2026-12-01', '2027-06-20', 'ON_TRACK'],
      ['2026-12-10', '2027-06-20', 'ON_TRACK'],
      ['2026-12-12', '2027-06-25', 'WATCH'],
    ]);
    const d = byCategory(
      rankProtectionActions(
        input([promise({ id: 'a', status: 'WATCH', slackDays: 5, drift: worse })]),
      ),
      'FORECAST_DETERIORATION',
    );
    expect(d).toHaveLength(1);
    expect(d[0]?.explanation).toMatch(/On track.*Watch/);
  });

  it('folds the movement into the CRITICAL risk action instead of adding a second action', () => {
    const actions = rankProtectionActions(
      input([promise({ id: 'a', status: 'AT_RISK', slackDays: -4, drift: later })]),
    );
    expect(byCategory(actions, 'FORECAST_DETERIORATION')).toEqual([]);
    expect(byCategory(actions, 'PROMISE_RISK')[0]?.explanation).toContain('19 days later');
  });
});

describe('upcoming and unlinked', () => {
  it('flags an on-track promise due inside the configured window, and none beyond it', () => {
    const actions = rankProtectionActions(
      input([
        promise({ id: 'soon', dueDate: '2027-02-01' as DateOnly }),
        promise({ id: 'far', dueDate: '2027-09-01' as DateOnly }),
        promise({ id: 'edge', dueDate: '2027-03-18' as DateOnly }),
      ]),
    );
    const up = byCategory(actions, 'UPCOMING');
    expect(up.map((a) => a.promises[0]?.id).sort()).toEqual(['edge', 'soon']);
    expect(up.every((a) => a.severity === 'LOW')).toBe(true);
  });

  it('uses the configured window, not a fixed one', () => {
    const actions = rankProtectionActions(
      input([promise({ id: 'soon', dueDate: '2027-02-01' as DateOnly })], {
        unplannedWindowDays: 30,
      }),
    );
    expect(byCategory(actions, 'UPCOMING')).toEqual([]);
  });

  it('does not raise an upcoming action for a promise that already has a risk action', () => {
    const actions = rankProtectionActions(
      input([
        promise({ id: 'a', status: 'WATCH', slackDays: 3, dueDate: '2027-01-05' as DateOnly }),
      ]),
    );
    expect(byCategory(actions, 'UPCOMING')).toEqual([]);
  });

  it('flags unlinked work as HIGH when the engine calls it unplanned, LOW when the date is far', () => {
    const actions = rankProtectionActions(
      input([
        promise({
          id: 'u',
          issueKeys: [],
          status: 'UNPLANNED',
          slackDays: null,
          forecastDate: null,
          dueDate: '2027-02-01' as DateOnly,
        }),
        promise({
          id: 'f',
          issueKeys: [],
          status: 'ON_TRACK',
          slackDays: null,
          forecastDate: null,
        }),
      ]),
    );
    const un = byCategory(actions, 'UNLINKED');
    expect(un.find((a) => a.promises[0]?.id === 'u')?.severity).toBe('HIGH');
    expect(un.find((a) => a.promises[0]?.id === 'f')?.severity).toBe('LOW');
    expect(un[0]?.target.kind).toBe('commitment');
  });
});

describe('pending customer acceptance', () => {
  const delivered = { lifecycle: 'DELIVERED_PENDING_ACCEPTANCE', status: 'DELIVERED' } as const;

  it('raises HIGH for a reported gap and MEDIUM for waiting or not yet requested', () => {
    const actions = rankProtectionActions(
      input([
        promise({ id: 'g', ...delivered, acceptance: 'GAP_REPORTED' }),
        promise({ id: 'w', ...delivered, acceptance: 'AWAITING_RESPONSE' }),
        promise({ id: 'n', ...delivered, acceptance: 'NOT_REQUESTED' }),
      ]),
    );
    const sev = (id: string) =>
      byCategory(actions, 'PENDING_ACCEPTANCE').find((a) => a.promises[0]?.id === id)?.severity;
    expect(sev('g')).toBe('HIGH');
    expect(sev('w')).toBe('MEDIUM');
    expect(sev('n')).toBe('MEDIUM');
  });

  it('never words the action as the promise being fulfilled', () => {
    const [a] = rankProtectionActions(
      input([promise({ id: 'w', ...delivered, acceptance: 'AWAITING_RESPONSE' })]),
    );
    expect([a?.title, a?.explanation, a?.recommendation].join(' ')).not.toMatch(/fulfilled/i);
  });
});

describe('configuration gaps', () => {
  it('turns each gap into one action, blocking ones HIGH and the rest LOW', () => {
    const actions = rankProtectionActions(
      input([], {
        configGaps: [
          {
            key: 'editors',
            title: 'Choose who can record commitments',
            detail: 'No editor group.',
            target: 'settings',
            blocking: true,
          },
          {
            key: 'acceptance',
            title: 'Set up customer acceptance',
            detail: 'No service desk.',
            target: 'settings',
            blocking: false,
          },
        ],
      }),
    );
    expect(actions.map((a) => [a.id, a.severity, a.freshness])).toEqual([
      ['CONFIGURATION:editors', 'HIGH', 'NOT_APPLICABLE'],
      ['CONFIGURATION:acceptance', 'LOW', 'NOT_APPLICABLE'],
    ]);
    expect(actions[0]?.target).toMatchObject({ kind: 'settings' });
  });
});

describe('ranking', () => {
  const mixed = (): ProtectionPromise[] => [
    promise({ id: 'w', status: 'WATCH', slackDays: 3, dueDate: '2027-01-10' as DateOnly }),
    promise({ id: 'b', status: 'BREACHED', slackDays: -9, dueDate: '2026-12-09' as DateOnly }),
    promise({ id: 'a', status: 'AT_RISK', slackDays: -4, dueDate: '2027-01-05' as DateOnly }),
    promise({ id: 'a2', status: 'AT_RISK', slackDays: -4, dueDate: '2027-01-03' as DateOnly }),
  ];

  it('orders by severity, then category, then the nearest contract date, and numbers ranks from 1', () => {
    const actions = rankProtectionActions(input(mixed()));
    const risk = byCategory(actions, 'PROMISE_RISK').map((a) => a.promises[0]?.id);
    expect(risk).toEqual(['b', 'a2', 'a', 'w']);
    expect(actions.map((a) => a.rank)).toEqual(actions.map((_, i) => i + 1));
    expect(actions[0]?.rankReason).toMatch(/critical/i);
  });

  it('gives the same order and ids whatever order the promises arrive in', () => {
    const forward = rankProtectionActions(input(mixed()));
    const reversed = rankProtectionActions(input(mixed().reverse()));
    expect(reversed.map((a) => a.id)).toEqual(forward.map((a) => a.id));
  });

  it('has unique, stable action ids', () => {
    const f = [flag('UNASSIGNED', 'PLAT-9'), flag('STALE', 'PLAT-9')];
    const actions = rankProtectionActions(
      input([
        ...mixed(),
        promise({ id: 'e', issueKeys: ['PLAT-9'], evidence: { state: 'CHECKED', flags: f } }),
      ]),
    );
    const ids = actions.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain('PROMISE_RISK:b');
    expect(ids).toContain('UNOWNED_WORK:PLAT-9');
  });

  it('reports how fresh the evidence is', () => {
    const [today, earlier] = rankProtectionActions(
      input([
        promise({ id: 'a', status: 'BREACHED', slackDays: -1 }),
        promise({
          id: 'b',
          status: 'AT_RISK',
          slackDays: -1,
          evaluatedAt: '2026-12-14T09:00:00.000Z' as IsoInstant,
          evaluatedOn: '2026-12-14' as DateOnly,
        }),
      ]),
    );
    expect(today?.freshness).toBe('TODAY');
    expect(earlier?.freshness).toBe('EARLIER');
    expect(earlier?.evidenceAt).toBe('2026-12-14T09:00:00.000Z');
    expect(earlier?.evidenceOn).toBe('2026-12-14');
  });

  it('lists the distinct owners and never carries money', () => {
    const [a] = rankProtectionActions(
      input([promise({ id: 'a', status: 'AT_RISK', slackDays: -1, ownerAccountId: 'acct-9' })]),
    );
    expect(a?.owners).toEqual(['acct-9']);
    expect(JSON.stringify(a)).not.toMatch(/arr/i);
  });
});
