import { describe, expect, it } from 'vitest';

import type { SimulationResult } from '../../../src/application/issue-context';
import {
  clampDelay,
  delayLabel,
  evidenceNote,
  hiddenCount,
  hostIssueBanner,
  ISSUE_ROW_LIMIT,
  LEDGER_MODULE_KEY,
  MAX_SLIDER_DAYS,
  moreHint,
  nextActionText,
  openCommitmentTarget,
  panelHeading,
  SHOW_LESS,
  SHOW_MORE,
  SIMULATION_BANNER,
  simulationAnnouncement,
  slackChangeLabel,
  slackLabel,
  statusChangeLabel,
  visibleRows,
} from '../../../src/frontend/issue-view-model';
import { dateOnly } from '../../helpers/builders';

describe('slack wording keeps the sign convention explicit', () => {
  it.each([
    [-12, '12 days late'],
    [-1, '1 day late'],
    [0, 'On the contractual date (0 days to spare)'],
    [1, '1 day to spare'],
    [31, '31 days to spare'],
    [null, 'Unknown (no forecast)'],
  ])('%s -> %s', (days, label) => {
    expect(slackLabel(days)).toBe(label);
  });

  it('slack change reads as room gained or lost', () => {
    expect(slackChangeLabel(-28)).toBe('28 days less room');
    expect(slackChangeLabel(1)).toBe('1 day more room');
    expect(slackChangeLabel(0)).toBe('No change in slack');
    expect(slackChangeLabel(null)).toBe('Slack change unknown');
  });
});

describe('simulation wording', () => {
  it('always says the result is not saved', () => {
    expect(SIMULATION_BANNER).toBe('SIMULATION — NOT SAVED');
  });
  it('labels the delay and the status change', () => {
    expect(delayLabel(14)).toBe('+14 days');
    expect(delayLabel(1)).toBe('+1 day');
    const name = (s: string) => s.toLowerCase();
    expect(statusChangeLabel('ON_TRACK', 'AT_RISK', name)).toBe('on_track → at_risk');
    expect(statusChangeLabel('ON_TRACK', 'ON_TRACK', name)).toBe('No status change (on_track)');
  });
  it.each([
    [14, 14],
    [14.6, 15],
    [-5, 0],
    [1000, MAX_SLIDER_DAYS],
    [Number.NaN, 0],
    ['14', 0],
    [undefined, 0],
  ])('clamps slider value %j to %j', (value, expected) => {
    expect(clampDelay(value)).toBe(expected);
  });
});

describe('host issue banner', () => {
  it('warns that unavailable Jira data means Unknown, not healthy', () => {
    const b = hostIssueBanner({
      state: 'UNAVAILABLE',
      reason: 'PERMISSION_DENIED',
      childrenTruncated: false,
    });
    expect(b.kind === 'warning' && b.message).toContain('Unknown rather than healthy');
    expect(b.kind === 'warning' && b.message).toContain('permission denied');
  });
  it('warns about truncated children and is silent otherwise', () => {
    expect(hostIssueBanner({ state: 'OK', reason: null, childrenTruncated: true }).kind).toBe(
      'warning',
    );
    expect(hostIssueBanner({ state: 'OK', reason: null, childrenTruncated: false })).toEqual({
      kind: 'none',
    });
  });
});

describe('five rows, then Show more', () => {
  const rows = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  it('shows at most five rows until the user asks for the rest', () => {
    expect(ISSUE_ROW_LIMIT).toBe(5);
    expect(visibleRows(rows, false)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(visibleRows(rows, true)).toEqual(rows);
    expect(hiddenCount(rows.length, false)).toBe(2);
    expect(hiddenCount(rows.length, true)).toBe(0);
  });
  it('five or fewer rows never offer Show more', () => {
    for (const n of [0, 1, 4, 5]) {
      const list = rows.slice(0, n);
      expect(visibleRows(list, false)).toEqual(list);
      expect(hiddenCount(n, false)).toBe(0);
    }
  });
  it('uses the specified wording and says how many are hidden', () => {
    expect(SHOW_MORE).toBe('Show more');
    expect(SHOW_LESS).toBe('Show fewer');
    expect(moreHint(1)).toBe('1 more customer promise is hidden.');
    expect(moreHint(7)).toBe('7 more customer promises are hidden.');
  });
});

describe('panel heading', () => {
  it('counts the customer commitments and names the issue', () => {
    expect(panelHeading(0, 'PLAT-12')).toBe('No open customer commitment depends on PLAT-12');
    expect(panelHeading(1, 'PLAT-12')).toBe('1 customer commitment depends on PLAT-12');
    expect(panelHeading(6, 'PLAT-12')).toBe('6 customer commitments depend on PLAT-12');
  });
});

describe('what-if result is announced as text', () => {
  const side = (status: SimulationResult['commitments'][number]['before']['status']) => ({
    status,
    forecastDate: dateOnly('2027-01-15'),
    slackDays: 16,
    explanation: 'x',
  });
  const result: SimulationResult = {
    simulation: 'NOT_SAVED',
    issueKey: 'PLAT-12',
    delayDays: 14,
    currentDeliveryDate: dateOnly('2027-01-15'),
    hypotheticalDeliveryDate: dateOnly('2027-01-29'),
    affectedCommitmentIds: ['1', '2'],
    commitments: [
      {
        summary:
          'Acme Health: forecast would be Jan 29, 2027, 2 days after the Jan 31, 2027 contract date.',
        id: '1',
        reference: 'C-101',
        customerName: 'Acme Health',
        title: 'Scheduled PDF reports',
        dueDate: dateOnly('2027-01-31'),
        before: side('ON_TRACK'),
        after: { ...side('AT_RISK'), reasonCodes: [], nextAction: 'REVIEW_PLAN_OR_RENEGOTIATE' },
        statusChanged: true,
        slackChangeDays: -14,
        arr: 24000000,
        arrText: '$240,000',
      },
      {
        summary: 'Globex Logistics: forecast Jan 29, 2027, 45 days to spare.',
        id: '2',
        reference: 'C-104',
        customerName: 'Globex Logistics',
        title: 'Scheduled PDF reports',
        dueDate: dateOnly('2027-03-15'),
        before: side('ON_TRACK'),
        after: { ...side('ON_TRACK'), reasonCodes: [], nextAction: 'NONE' },
        statusChanged: false,
        slackChangeDays: -14,
      },
    ],
    worsenedCount: 1,
    explanation: 'Moving PLAT-12 later by 14 days.',
  };

  it('says it is not saved, names the delay and the delivery dates, and reads each result', () => {
    const text = simulationAnnouncement(result);
    expect(text.startsWith('Simulation, not saved.')).toBe(true);
    expect(text).toContain('+14 days on PLAT-12');
    // Dates keep a no-break space between month and day (V2 format rule).
    expect(text).toContain('from Jan\u00a015, 2027 to Jan\u00a029, 2027');
    expect(text).toContain('1 of 2 commitments gets worse.');
    expect(text).toContain('Acme Health: forecast would be Jan 29, 2027');
    expect(text).toContain('Globex Logistics: forecast Jan 29, 2027');
  });

  it('never reads ARR out loud, even to an editor', () => {
    expect(simulationAnnouncement(result)).not.toMatch(/\$|240|ARR/);
  });

  it('handles nothing getting worse, one commitment, and an unknown delivery date', () => {
    const calm = simulationAnnouncement({
      ...result,
      worsenedCount: 0,
      commitments: [result.commitments[1] as SimulationResult['commitments'][number]],
      currentDeliveryDate: null,
      hypotheticalDeliveryDate: null,
    });
    expect(calm).toContain('No commitment gets worse.');
    expect(calm).toContain('The delivery date of PLAT-12 is not known');
    expect(calm).not.toContain('undefined');
  });

  it('says so when no commitment depends on the issue', () => {
    expect(
      simulationAnnouncement({
        ...result,
        commitments: [],
        affectedCommitmentIds: [],
        worsenedCount: 0,
      }),
    ).toContain('No customer commitment depends on PLAT-12.');
  });
});

describe('open-from-panel navigation and next-action wording', () => {
  it('targets the Kept page module with a commitment path', () => {
    expect(openCommitmentTarget('abc-1')).toEqual({
      target: 'module',
      moduleKey: LEDGER_MODULE_KEY,
      path: '/commitments/abc-1',
    });
  });

  it('turns every known action code into plain words and falls back safely', () => {
    for (const code of [
      'NONE',
      'MONITOR',
      'REVIEW_PLAN_OR_RENEGOTIATE',
      'LINK_WORK_OR_RENEGOTIATE',
      'RESOLVE_BREACH',
      'REQUEST_CUSTOMER_ACCEPTANCE',
      'RESTORE_JIRA_ACCESS_OR_LINK',
      'ADD_DATES_TO_LINKED_WORK',
    ]) {
      expect(nextActionText(code)).not.toBe('Review');
      expect(nextActionText(code)).not.toMatch(/_/u);
    }
    expect(nextActionText('SOMETHING_NEW')).toBe('Review');
  });

  it('never presents a partial or missing read as a confirmed healthy status', () => {
    expect(evidenceNote('COMPLETE')).toBeNull();
    expect(evidenceNote('PARTIAL')).toMatch(/not a confirmed healthy status/u);
    expect(evidenceNote('UNAVAILABLE')).toMatch(/could not be read/u);
  });
});
