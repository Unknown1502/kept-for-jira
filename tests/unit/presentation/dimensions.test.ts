import { describe, expect, it } from 'vitest';

import { jiraChipsOf, statusesFromFacts } from '../../../src/application/presentation/dimensions';
import type { DeliveryFacts } from '../../../src/domain/forecast/forecast.types';

const link = (issueKey: string) => ({ issueKey }) as never;

describe('Jira status words for the chips', () => {
  it('maps each readable issue to its own status, falling back to Done only when finished', () => {
    const facts = {
      outcome: 'AVAILABLE',
      issues: [
        { issueKey: 'A-1', availability: 'OK', statusName: 'In Review', isDone: false },
        { issueKey: 'A-2', availability: 'OK', statusName: null, isDone: true },
        { issueKey: 'A-3', availability: 'OK', statusName: null, isDone: false },
        { issueKey: 'A-4', availability: 'UNAVAILABLE', statusName: 'Done', isDone: true },
      ],
    } as unknown as DeliveryFacts;
    const m = statusesFromFacts(facts);
    expect(m.get('A-1')).toBe('In Review');
    expect(m.get('A-2')).toBe('Done');
    // No word from Jira is no word: never a guess.
    expect(m.has('A-3')).toBe(false);
    expect(m.has('A-4')).toBe(false);
  });

  it('says nothing when the read failed, and keeps every key', () => {
    const unavailable = { outcome: 'UNAVAILABLE' } as unknown as DeliveryFacts;
    const m = statusesFromFacts(unavailable);
    expect(m.size).toBe(0);
    expect(jiraChipsOf([link('A-1'), link('A-2')], m)).toEqual([
      { key: 'A-1', status: null },
      { key: 'A-2', status: null },
    ]);
  });
});
