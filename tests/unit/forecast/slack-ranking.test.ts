import { describe, expect, it } from 'vitest';

import { rankBySlack } from '../../../src/domain/forecast/slack-ranking';
import type { SlackRankable } from '../../../src/domain/forecast/slack-ranking';
import { dateOnly } from '../../helpers/builders';

const item = (id: string, due: string, slackDays: number | null): SlackRankable => ({
  id,
  dueDate: dateOnly(due),
  slackDays,
});
const order = (items: SlackRankable[]) => rankBySlack(items, (i) => i).map((i) => i.id);

describe('rankBySlack: least slack first, unknown is never safe', () => {
  it('orders negative, zero and positive slack ascending', () => {
    expect(
      order([
        item('pos', '2027-03-15', 20),
        item('zero', '2027-02-01', 0),
        item('neg', '2027-01-31', -12),
      ]),
    ).toEqual(['neg', 'zero', 'pos']);
  });

  it('places unknown slack after late promises and before any promise with room to spare', () => {
    expect(
      order([
        item('ok', '2027-03-01', 0),
        item('unknown', '2027-03-15', null),
        item('late', '2027-01-31', -1),
      ]),
    ).toEqual(['late', 'unknown', 'ok']);
  });

  it('breaks ties by contractual date, then id, deterministically', () => {
    const tied = [
      item('b', '2027-02-01', 5),
      item('c', '2027-01-15', 5),
      item('a', '2027-02-01', 5),
    ];
    expect(order(tied)).toEqual(['c', 'a', 'b']);
    expect(order([...tied].reverse())).toEqual(['c', 'a', 'b']);
  });

  it('two unknowns tie-break the same way', () => {
    expect(order([item('y', '2027-02-01', null), item('x', '2027-02-01', null)])).toEqual([
      'x',
      'y',
    ]);
  });

  it('does not mutate its input and is stable for an empty list', () => {
    const input = [item('b', '2027-02-01', 1), item('a', '2027-02-01', -1)];
    const copy = [...input];
    rankBySlack(input, (i) => i);
    expect(input).toEqual(copy);
    expect(order([])).toEqual([]);
  });
});
