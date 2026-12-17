import { describe, expect, it } from 'vitest';

import {
  describeError,
  describeInstant,
  describeSource,
  STATE_LABEL,
} from '../../../src/frontend/automation-view';

describe('automation view wording', () => {
  it('only the observed state is called "Working"', () => {
    const working = Object.entries(STATE_LABEL).filter(([, label]) => label === 'Working');
    expect(working.map(([state]) => state)).toEqual(['OBSERVED']);
    expect(Object.values(STATE_LABEL).join(' ')).not.toMatch(/active/i);
  });

  it('formats instants in UTC and reads a missing one as no activity', () => {
    expect(describeInstant('2026-12-16T09:00:00.000Z')).toBe('Dec 16, 2026, 09:00 UTC');
    expect(describeInstant(null)).toBe('No activity yet');
    expect(describeInstant('garbage')).toBe('No activity yet');
  });

  it('explains known codes and shows unknown ones as they are', () => {
    expect(describeError('RATE_LIMITED')).toMatch(/slow down/);
    expect(describeError('SOMETHING_ELSE')).toBe('SOMETHING_ELSE');
    expect(describeError(null)).toMatch(/No error code/);
    expect(describeSource('avi:jira:deleted:issue')).toBe('Issue deleted');
  });
});
