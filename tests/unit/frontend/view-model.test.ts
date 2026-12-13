import { describe, expect, it } from 'vitest';

import {
  auditLabel,
  buildCommitmentPayload,
  demoClockText,
  demoErrorText,
  demoOutcomeAppearance,
  demoStatusText,
  describeAuditChange,
  diffPatch,
  EMPTY_FORM,
  errorMessage,
  formatArr,
  formatMoney,
  jiraReadinessText,
  lifecycleLabel,
  minorUnitsToInput,
  parseMoneyInput,
  statusStyle,
} from '../../../src/frontend/view-model';
import type { DemoStatusShape } from '../../../src/frontend/view-model';

describe('status presentation', () => {
  it('never renders an unknown or unrecognised status as success', () => {
    expect(statusStyle('UNKNOWN').appearance).not.toBe('success');
    expect(statusStyle('SOMETHING_NEW').appearance).toBe('default');
    expect(statusStyle('SOMETHING_NEW').label).toBe('Unknown');
  });

  it('labels every real status and lifecycle state in words', () => {
    for (const s of [
      'ON_TRACK',
      'WATCH',
      'AT_RISK',
      'BREACHED',
      'UNPLANNED',
      'UNKNOWN',
      'DELIVERED',
    ]) {
      expect(statusStyle(s).label.length).toBeGreaterThan(2);
    }
    expect(lifecycleLabel('DELIVERED_PENDING_ACCEPTANCE')).toContain('awaiting customer');
    expect(lifecycleLabel('???')).toBe('Unknown');
    expect(auditLabel('COMMITMENT_RENEGOTIATED')).toBe('Due date renegotiated');
    expect(auditLabel('NEW_TYPE')).toBe('NEW_TYPE');
  });
});

describe('money', () => {
  it.each([
    ['245000', 24_500_000],
    ['245,000.5', 24_500_050],
    ['245,000.50', 24_500_050],
    ['0.01', 1],
    ['1.', 100],
    ['  12 ', 1200],
  ])('parses %j to %d minor units without floating point', (text, minor) => {
    expect(parseMoneyInput(text, 'USD')).toEqual({ ok: true, minorUnits: minor });
  });

  it.each(['', 'abc', '-5', '1.234', '1e6', '12,34,x', '9999999999999999'])(
    'rejects %j',
    (text) => {
      expect(parseMoneyInput(text, 'USD').ok).toBe(false);
    },
  );

  it('respects the currency exponent (JPY has none, KWD has three)', () => {
    expect(parseMoneyInput('1500', 'JPY')).toEqual({ ok: true, minorUnits: 1500 });
    expect(parseMoneyInput('1.5', 'JPY').ok).toBe(false);
    expect(parseMoneyInput('1.234', 'KWD')).toEqual({ ok: true, minorUnits: 1234 });
  });

  it('round-trips through the edit box', () => {
    for (const minor of [0, 1, 99, 100, 24_500_050]) {
      expect(parseMoneyInput(minorUnitsToInput(minor, 'USD'), 'USD')).toEqual({
        ok: true,
        minorUnits: minor,
      });
    }
    expect(minorUnitsToInput(1500, 'JPY')).toBe('1500');
  });

  it('formats for display', () => {
    expect(formatMoney(24_500_050, 'USD')).toBe('$245,000.50');
    expect(formatMoney(5, 'NOT-A-CODE')).toBe('5');
  });
});

describe('form payload', () => {
  const filled = {
    ...EMPTY_FORM,
    customerName: ' Acme ',
    title: 'Reports',
    dueDate: '2027-01-31',
    arr: '1,000.00',
    ownerAccountId: 'acct-1',
    consequence: '   ',
  };

  it('trims, converts ARR to minor units and sends blanks as null', () => {
    const r = buildCommitmentPayload(filled, 'USD');
    expect(r.ok && r.body).toMatchObject({
      customerName: 'Acme',
      arr: 100_000,
      graceDays: 0,
      consequence: null,
      description: null,
    });
  });

  it('reports un-sendable numbers next to their field and leaves business rules to the server', () => {
    const r = buildCommitmentPayload({ ...filled, arr: 'lots', graceDays: '1.5' }, 'USD');
    expect(!r.ok && Object.keys(r.errors).sort()).toEqual(['arr', 'graceDays']);
    // an empty title is a *server* rule: the client still sends it and shows the server's message
    expect(buildCommitmentPayload({ ...filled, title: '' }, 'USD').ok).toBe(true);
  });

  it('diffs only what changed', () => {
    expect(diffPatch({ a: 1, b: 'x', c: null }, { a: 1, b: 'y', c: null })).toEqual({ b: 'y' });
  });

  it('a blank ARR is sent as not recorded (null), never as zero; a typed zero is a recorded zero', () => {
    for (const blank of ['', '   ', '\t'])
      expect(buildCommitmentPayload({ ...filled, arr: blank }, 'USD')).toMatchObject({
        ok: true,
        body: { arr: null },
      });
    expect(buildCommitmentPayload({ ...filled, arr: '0' }, 'USD')).toMatchObject({
      ok: true,
      body: { arr: 0 },
    });
  });

  it('editing a promise with no ARR and leaving the box blank does not change its ARR', () => {
    // CommitmentForm fills the box with '' when the stored ARR is null.
    const stored = { customerName: 'Acme', arr: null };
    const r = buildCommitmentPayload({ ...filled, customerName: 'Acme', arr: '' }, 'USD');
    if (!r.ok) throw new Error('payload');
    expect(diffPatch(stored, r.body)).not.toHaveProperty('arr');
  });
});

describe('ARR display', () => {
  it('never shows missing ARR as an amount, and says why it is missing', () => {
    expect(formatArr(null, 'USD', true)).toBe('Not in source');
    expect(formatArr(null, 'USD', false)).toBe('Not set');
    for (const shown of [formatArr(null, 'USD', true), formatArr(null, 'JPY', false)])
      expect(shown).not.toMatch(/\d|\$|¥/);
  });

  it('shows a recorded zero as an amount, distinct from not recorded', () => {
    expect(formatArr(0, 'USD', false)).toBe('$0.00');
    expect(formatArr(24_000_000, 'USD', true)).toBe('$240,000.00');
    expect(formatArr(240_000, 'JPY', false)).toBe('¥240,000');
  });
});

describe('history descriptions', () => {
  it('shows both the original and the revised date after a renegotiation', () => {
    const text = describeAuditChange(
      'COMMITMENT_RENEGOTIATED',
      '{"dueDate":"2026-12-31"}',
      '{"dueDate":"2027-03-31","reason":"Scope change"}',
    );
    expect(text).toBe('Due date 2026-12-31 -> 2027-03-31. Reason: Scope change');
  });

  it('describes waivers and status changes, and never invents detail', () => {
    expect(describeAuditChange('COMMITMENT_WAIVED', null, '{"reason":"Cancelled"}')).toBe(
      'Reason: Cancelled',
    );
    expect(
      describeAuditChange('RISK_STATUS_CHANGED', '{"status":"ON_TRACK"}', '{"status":"AT_RISK"}'),
    ).toBe('On track -> At risk');
    expect(describeAuditChange('COMMITMENT_CREATED', null, '{"arr":1}')).toBeNull();
  });

  it('is null for non-editors (no payload) and for malformed payloads', () => {
    expect(describeAuditChange('COMMITMENT_RENEGOTIATED', undefined, undefined)).toBeNull();
    expect(describeAuditChange('COMMITMENT_RENEGOTIATED', 'not json', '[]')).toBeNull();
  });

  it('does not echo ARR from an edit payload, only the changed field names', () => {
    expect(describeAuditChange('COMMITMENT_UPDATED', '{"arr":1}', '{"arr":2}')).toBe(
      'Changed: arr',
    );
  });
});

describe('error messages', () => {
  it('maps platform codes to plain language and passes validation text through', () => {
    expect(errorMessage({ code: 'FORBIDDEN', message: 'x' })).toContain('permission');
    expect(errorMessage({ code: 'CONFLICT', message: 'x' })).toContain('Reload');
    expect(errorMessage({ code: 'VALIDATION_FAILED', message: 'Title is required.' })).toBe(
      'Title is required.',
    );
  });
});

describe('Settings > Demo environment (P0-3)', () => {
  const base: DemoStatusShape = {
    state: 'NOT_LOADED',
    present: [],
    missing: ['C-101', 'C-104', 'C-102', 'C-103', 'C-105'],
    blockedBy: [],
    demoClock: { active: false, date: null, dateLabel: null },
    readiness: { jira: 'CONFIGURED', missingIssues: [], propertySyncPending: [] },
    lastOperation: null,
  };

  it('states every status in words, naming what is missing or blocking', () => {
    expect(demoStatusText(base)).toBe('Not loaded');
    expect(
      demoStatusText({ ...base, state: 'LOADED', present: ['a', 'b', 'c', 'd', 'e'], missing: [] }),
    ).toBe('Demo data loaded (5 of 5 synthetic commitments)');
    expect(
      demoStatusText({ ...base, state: 'PARTIAL', present: ['C-101'], missing: ['C-102'] }),
    ).toBe('Demo setup incomplete (1 of 5 synthetic commitments; missing C-102)');
    expect(demoStatusText({ ...base, state: 'BLOCKED', blockedBy: ['C-101'] })).toBe(
      'Blocked: C-101 already belong to records the demo seeder did not create',
    );
  });

  it('reports Jira readiness honestly', () => {
    expect(jiraReadinessText(base.readiness)).toBe(
      'Jira artifacts configured (PLAT-12, PLAT-20, PLAT-31 found)',
    );
    expect(
      jiraReadinessText({ ...base.readiness, jira: 'MISSING', missingIssues: ['PLAT-20'] }),
    ).toBe('Jira artifacts missing: PLAT-20');
    expect(jiraReadinessText({ ...base.readiness, jira: 'UNAVAILABLE' })).toBe(
      'Jira artifacts not checked: Jira did not respond',
    );
  });

  it('shows the demo clock as active with its date, or inactive', () => {
    expect(demoClockText(base.demoClock)).toBe('Inactive');
    expect(
      demoClockText({ active: true, date: '2026-12-16', dateLabel: 'Dec\u00a016, 2026' }),
    ).toBe('Active: Dec\u00a016, 2026');
  });

  it('is green only for a complete result; anything partial is a warning', () => {
    for (const ok of ['LOADED', 'ALREADY_LOADED', 'RESET', 'NOTHING_TO_RESET']) {
      expect(demoOutcomeAppearance(ok)).toBe('success');
    }
    for (const partial of ['INCOMPLETE', 'PARTIAL', 'SOMETHING_NEW']) {
      expect(demoOutcomeAppearance(partial)).toBe('warning');
    }
  });

  it('explains a refusal without blaming another user', () => {
    expect(demoErrorText({ code: 'FORBIDDEN', message: 'x' })).toBe(
      'Only Jira administrators can load or reset demo data.',
    );
    expect(
      demoErrorText({ code: 'CONFLICT', message: 'A demo load or reset is already running.' }),
    ).toBe('A demo load or reset is already running.');
    expect(demoErrorText({ code: 'INTERNAL', message: 'stack' })).toBe(
      'Something went wrong. Please try again.',
    );
  });
});
