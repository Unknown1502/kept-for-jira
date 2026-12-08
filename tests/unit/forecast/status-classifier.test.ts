import { describe, expect, it } from 'vitest';

import { classifyStatus } from '../../../src/domain/forecast/status-classifier';
import type { ClassifierInput } from '../../../src/domain/forecast/status-classifier';
import { addDays } from '../../../src/domain/shared/dates';
import { dateOnly } from '../../helpers/builders';

const today = dateOnly('2026-06-01');
const due = dateOnly('2026-09-01');

function input(overrides: Partial<ClassifierInput> = {}): ClassifierInput {
  return {
    dueDate: due,
    graceDays: 0,
    today,
    hasPrimaryLinks: true,
    delivered: false,
    forecastDate: addDays(due, -30),
    riskMarginDays: 7,
    unplannedWindowDays: 90,
    ...overrides,
  };
}

describe('classifyStatus: priority ladder', () => {
  it('DELIVERED wins over everything, even when overdue', () => {
    expect(
      classifyStatus(input({ delivered: true, today: addDays(due, 400), forecastDate: null }))
        .status,
    ).toBe('DELIVERED');
  });

  it('BREACHED only strictly after due date + grace', () => {
    const grace = 5;
    const lastSafeDay = addDays(due, grace);
    expect(
      classifyStatus(input({ graceDays: grace, today: lastSafeDay, forecastDate: due })).status,
    ).not.toBe('BREACHED');
    expect(
      classifyStatus(
        input({ graceDays: grace, today: addDays(lastSafeDay, 1), forecastDate: lastSafeDay }),
      ).status,
    ).toBe('BREACHED');
  });

  it('BREACHED outranks UNPLANNED: an overdue promise with no linked work is a breach', () => {
    expect(
      classifyStatus(input({ hasPrimaryLinks: false, forecastDate: null, today: addDays(due, 1) }))
        .status,
    ).toBe('BREACHED');
  });

  it('applies grace days before declaring a breach but still flags AT_RISK inside the grace period', () => {
    const r = classifyStatus(
      input({ graceDays: 10, today: addDays(due, 3), forecastDate: addDays(due, 6) }),
    );
    expect(r.status).toBe('AT_RISK');
  });
});

describe('classifyStatus: UNPLANNED at the 90-day boundary', () => {
  const noLinks = { hasPrimaryLinks: false, forecastDate: null } as const;

  it('is UNPLANNED when due exactly 90 days out', () => {
    expect(classifyStatus(input({ ...noLinks, today: addDays(due, -90) })).status).toBe(
      'UNPLANNED',
    );
  });

  it('is not UNPLANNED when due 91 days out; it is UNKNOWN (never green) with a clear reason', () => {
    const r = classifyStatus(input({ ...noLinks, today: addDays(due, -91) }));
    expect(r.status).toBe('UNKNOWN');
    expect(r.unknownReason).toBe('NO_LINKED_WORK');
  });

  it('is UNPLANNED when already past due but still inside the grace period', () => {
    expect(classifyStatus(input({ ...noLinks, graceDays: 7, today: addDays(due, 2) })).status).toBe(
      'UNPLANNED',
    );
  });

  it('honours a configured window', () => {
    expect(
      classifyStatus(input({ ...noLinks, unplannedWindowDays: 30, today: addDays(due, -31) }))
        .status,
    ).toBe('UNKNOWN');
    expect(
      classifyStatus(input({ ...noLinks, unplannedWindowDays: 30, today: addDays(due, -30) }))
        .status,
    ).toBe('UNPLANNED');
  });
});

describe('classifyStatus: AT_RISK / WATCH / ON_TRACK boundaries', () => {
  // slack = dueDate - forecastDate (in days)
  const withSlack = (slack: number, margin = 7) =>
    classifyStatus(input({ forecastDate: addDays(due, -slack), riskMarginDays: margin })).status;

  it('AT_RISK when the forecast lands after the due date (slack < 0)', () => {
    expect(withSlack(-1)).toBe('AT_RISK');
    expect(withSlack(-60)).toBe('AT_RISK');
  });

  it('WATCH for 0 <= slack < margin', () => {
    expect(withSlack(0)).toBe('WATCH');
    expect(withSlack(6)).toBe('WATCH');
  });

  it('ON_TRACK once slack reaches the margin', () => {
    expect(withSlack(7)).toBe('ON_TRACK');
    expect(withSlack(45)).toBe('ON_TRACK');
  });

  it('respects a configured margin, including zero', () => {
    expect(withSlack(13, 14)).toBe('WATCH');
    expect(withSlack(14, 14)).toBe('ON_TRACK');
    expect(withSlack(0, 0)).toBe('ON_TRACK');
    expect(withSlack(-1, 0)).toBe('AT_RISK');
  });
});

describe('classifyStatus: unknown is never green', () => {
  it('no forecast at all means UNKNOWN / INSUFFICIENT_EVIDENCE, not ON_TRACK', () => {
    const r = classifyStatus(input({ forecastDate: null }));
    expect(r.status).toBe('UNKNOWN');
    expect(r.unknownReason).toBe('INSUFFICIENT_EVIDENCE');
  });

  it('never returns ON_TRACK without a forecast, for any combination of the other inputs', () => {
    for (const graceDays of [0, 3, 30]) {
      for (const offset of [-400, -91, -90, -1, 0, 1, 90, 400]) {
        for (const hasPrimaryLinks of [true, false]) {
          const r = classifyStatus(
            input({ graceDays, hasPrimaryLinks, today: addDays(due, offset), forecastDate: null }),
          );
          expect(r.status).not.toBe('ON_TRACK');
          expect(r.status).not.toBe('WATCH');
        }
      }
    }
  });
});
