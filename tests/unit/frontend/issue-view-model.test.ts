import { describe, expect, it } from 'vitest';

import {
  clampDelay,
  delayLabel,
  hostIssueBanner,
  MAX_SLIDER_DAYS,
  SIMULATION_BANNER,
  slackChangeLabel,
  slackLabel,
  statusChangeLabel,
} from '../../../src/frontend/issue-view-model';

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
