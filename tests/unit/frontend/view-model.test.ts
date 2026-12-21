import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { MIN_READY_REASON } from '../../../src/application/gap-hold';
import { MIN_WAIVER_REASON } from '../../../src/application/ledger-service';
import {
  auditLabel,
  buildCommitmentPayload,
  clearFieldError,
  DESCRIPTION_FIELD,
  describeAuditChange,
  diffPatch,
  EMPTY_FORM,
  errorMessage,
  formatArr,
  formatMoney,
  isFiltered,
  ledgerEmpty,
  lifecycleLabel,
  minorUnitsToInput,
  pageRange,
  parseMoneyInput,
  patchQuery,
  READY_REASON_MIN,
  readyProblem,
  reasonPrompt,
  renegotiateProblems,
  retainedNotice,
  sentenceSegments,
  statsLine,
  waiverProblem,
  WAIVER_REASON_MIN,
  sortOptions,
  statusStyle,
} from '../../../src/frontend/view-model';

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
    // a business rule (here: a date in the past or a long title) is not judged by the client
    expect(buildCommitmentPayload({ ...filled, title: 'x'.repeat(500) }, 'USD').ok).toBe(true);
  });

  it('reports every empty required field at once, in the design wording, and sends nothing', () => {
    const r = buildCommitmentPayload(EMPTY_FORM, 'USD');
    expect(r.ok).toBe(false);
    expect(!r.ok && r.errors).toEqual({
      customerName: "Enter the customer's name.",
      title: 'Describe what was promised.',
      dueDate: 'Enter the contract date.',
      ownerAccountId: 'Choose the accountable owner.',
    });
    // whitespace is empty; ARR is optional and is not on the list
    const spaces = buildCommitmentPayload({ ...filled, title: '   ' }, 'USD');
    expect(!spaces.ok && Object.keys(spaces.errors)).toEqual(['title']);
    expect(buildCommitmentPayload({ ...filled, arr: '' }, 'USD').ok).toBe(true);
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

describe('ledger controls (state only; the server filters, sorts and pages)', () => {
  const query = {
    bucket: 'ALL',
    search: '',
    customer: null,
    due: 'ANY',
    linked: 'ANY',
    owner: 'ANY',
    sort: 'urgency',
    direction: 'asc',
    page: 1,
  } as const;

  it('offers sorting by ARR only to viewers of ARR', () => {
    expect(sortOptions(true).map((o) => o.value)).toEqual([
      'urgency',
      'contractDate',
      'forecastDate',
      'slack',
      'arr',
      'updated',
    ]);
    expect(sortOptions(false).map((o) => o.value)).toEqual([
      'urgency',
      'contractDate',
      'forecastDate',
      'slack',
      'updated',
    ]);
  });

  it('a changed filter or sort goes back to page 1; paging keeps the filters', () => {
    const paged = { ...query, page: 3 };
    expect(patchQuery(paged, { bucket: 'BREACHED' })).toMatchObject({
      bucket: 'BREACHED',
      page: 1,
    });
    expect(patchQuery(paged, { search: 'acme' }).page).toBe(1);
    expect(patchQuery(paged, { due: 'OVERDUE' }).page).toBe(1);
    expect(patchQuery(paged, { sort: 'slack', direction: 'desc' }).page).toBe(1);
    expect(patchQuery({ ...query, bucket: 'WATCH' }, { page: 2 })).toMatchObject({
      bucket: 'WATCH',
      page: 2,
    });
  });

  it('knows when anything narrows the list', () => {
    expect(isFiltered(query)).toBe(false);
    expect(isFiltered({ ...query, sort: 'slack', direction: 'desc', page: 4 })).toBe(false);
    for (const patch of [
      { bucket: 'AT_RISK' },
      { search: 'x' },
      { customer: 'Initech' },
      { due: 'NEXT_30' },
      { linked: 'UNLINKED' },
      { owner: 'ME' },
    ] as const) {
      expect(isFiltered({ ...query, ...patch })).toBe(true);
    }
  });

  it('empty states say what to do, and differ for an empty ledger and an empty filter', () => {
    expect(ledgerEmpty({ total: 0, matching: 0, canEdit: true })).toEqual({
      kind: 'none',
      header: 'No commitments yet',
      description:
        'Record the first promise you made to a customer, or import them from a CSV file.',
    });
    expect(ledgerEmpty({ total: 0, matching: 0, canEdit: false })?.description).toBe(
      'Commitment Editors have not recorded any promises yet.',
    );
    expect(ledgerEmpty({ total: 5, matching: 0, canEdit: true })).toEqual({
      kind: 'no-match',
      header: 'No commitment matches these filters',
      description: 'Clear the filters to see all 5 commitments.',
    });
    expect(ledgerEmpty({ total: 1, matching: 0, canEdit: true })?.description).toBe(
      'Clear the filters to see the 1 commitment.',
    );
    expect(ledgerEmpty({ total: 5, matching: 2, canEdit: true })).toBeNull();
  });

  it('the page range uses an en dash and the real page size', () => {
    expect(pageRange({ page: 1, pageSize: 25, matching: 60, shown: 25 })).toBe(
      'Showing 1–25 of 60',
    );
    expect(pageRange({ page: 3, pageSize: 25, matching: 60, shown: 10 })).toBe(
      'Showing 51–60 of 60',
    );
    expect(pageRange({ page: 1, pageSize: 25, matching: 1, shown: 1 })).toBe('Showing 1 of 1');
    expect(pageRange({ page: 1, pageSize: 25, matching: 0, shown: 0 })).toBe('');
  });
});

describe('last-known data is labelled, never passed off as current', () => {
  it('names the time of the data that is still on screen', () => {
    expect(retainedNotice('Dec 16, 2026, 09:30')).toBe(
      'Showing the last data Kept loaded (Dec 16, 2026, 09:30). It could not be refreshed, so it may be out of date.',
    );
  });
});

describe('the portfolio sentence is laid out as inline pieces', () => {
  it('keeps edge spaces as no-break spaces and the filter bucket on its piece', () => {
    const out = sentenceSegments([
      { text: '5 commitments carry $575,000 in ARR' },
      { text: ' (1 without ARR recorded)' },
      { text: '.' },
      { text: ' ' },
      { text: '2 at risk', bucket: 'AT_RISK' },
      { text: ' and ' },
      { text: '1 breached', bucket: 'BREACHED' },
      { text: '.' },
    ]);
    expect(out.map((p) => p.text)).toEqual([
      '5 commitments carry $575,000 in ARR',
      '\u00a0(1 without ARR recorded)',
      '.',
      '\u00a0',
      '2 at risk',
      '\u00a0and\u00a0',
      '1 breached',
      '.',
    ]);
    expect(out.filter((p) => p.bucket !== undefined).map((p) => p.bucket)).toEqual([
      'AT_RISK',
      'BREACHED',
    ]);
    expect(new Set(out.map((p) => p.key)).size).toBe(out.length);
  });
  it('never contains an exposure total word', () => {
    const text = sentenceSegments([{ text: '3 commitments.' }])
      .map((p) => p.text)
      .join('');
    expect(text).not.toMatch(/exposure|at stake|total at risk/i);
  });
});

describe('the ledger stats line', () => {
  it('lists closed promises, the next contract date and the last evaluation', () => {
    expect(
      statsLine({
        fulfilledOnTime: { count: 1, refs: ['C-099'] },
        missed: { count: 0, refs: [] },
        nextContract: { date: 'Jan\u00a015, 2027', reference: 'C-101' },
        evaluated: 'Dec\u00a016, 2026 · demo clock',
      }),
    ).toBe(
      'Fulfilled on time: 1 (C-099). Missed: 0. Next contract date: Jan\u00a015, 2027 (C-101). Last evaluated Dec\u00a016, 2026 · demo clock.',
    );
  });
  it('handles an empty ledger without inventing a date', () => {
    expect(
      statsLine({
        fulfilledOnTime: { count: 0, refs: [] },
        missed: { count: 0, refs: [] },
        nextContract: null,
        evaluated: null,
      }),
    ).toBe('Fulfilled on time: 0. Missed: 0. No upcoming contract date.');
  });
});

describe('waiver and renegotiation feedback', () => {
  it('uses the same minimum reason length as the server', () => {
    expect(WAIVER_REASON_MIN).toBe(MIN_WAIVER_REASON);
  });
  it('asks for at least 15 characters and says how many were given', () => {
    expect(waiverProblem('')).toBe('Give a reason of at least 15 characters.');
    expect(waiverProblem('too short')).toBe('Give a reason of at least 15 characters (9 so far).');
    expect(waiverProblem('   padded   ')).toBe(
      'Give a reason of at least 15 characters (6 so far).',
    );
    expect(waiverProblem('Customer cancelled the module')).toBeNull();
    expect(waiverProblem('123456789012345')).toBeNull();
  });
  it('requires a real, different date and a reason to renegotiate', () => {
    expect(renegotiateProblems('', '2027-01-15', '')).toEqual({
      date: 'Choose the new contract date.',
      reason: 'Give the reason the date moved.',
    });
    expect(renegotiateProblems('2027-01-15', '2027-01-15', 'x').date).toBe(
      'Choose a date different from the current contract date.',
    );
    expect(renegotiateProblems('2027-02-15', '2027-01-15', 'Customer asked')).toEqual({
      date: null,
      reason: null,
    });
  });
});

describe('the reason an edit must carry (R3)', () => {
  it('is required for any commercial change on an active commitment, not only the date', () => {
    for (const field of ['arr', 'title', 'customerName', 'graceDays']) {
      const p = reasonPrompt('ACTIVE', { [field]: 'x' });
      expect(p.required).toBe(true);
      expect(p.label).toBe('Reason for the change');
    }
  });

  it('keeps the date wording when only the date moves', () => {
    expect(reasonPrompt('ACTIVE', { dueDate: '2027-04-01' })).toMatchObject({
      required: true,
      label: 'Reason for moving the date',
    });
  });

  it('is not shown for a Draft, for non-commercial fields, or for an unchanged form', () => {
    expect(reasonPrompt('DRAFT', { arr: 1 }).required).toBe(false);
    expect(reasonPrompt('ACTIVE', { consequence: 'x', description: 'y' }).required).toBe(false);
    expect(reasonPrompt('ACTIVE', {}).required).toBe(false);
  });
});

describe('the promise description field (R4)', () => {
  it('says plainly that it is shown on the customer Proof Pack, and is not called Notes', () => {
    expect(DESCRIPTION_FIELD.label).not.toMatch(/notes/i);
    expect(DESCRIPTION_FIELD.help).toMatch(/Proof Pack/);
  });

  it('the form takes its label from that constant, never a literal "Notes"', () => {
    const src = readFileSync(join(__dirname, '../../../src/frontend/CommitmentForm.tsx'), 'utf8');
    expect(src).toContain('DESCRIPTION_FIELD.label');
    expect(src).not.toMatch(/label="Notes"/);
  });
});

describe('a corrected field stops showing its error (D4)', () => {
  const errors = {
    customerName: 'Enter the customer’s name.',
    dueDate: 'Enter the contract date.',
  };

  it('removes only the field that changed', () => {
    expect(clearFieldError(errors, 'customerName')).toEqual({
      dueDate: 'Enter the contract date.',
    });
    expect(clearFieldError({ reason: 'Say why.' }, 'reason')).toEqual({});
  });

  it('keeps the same object when there was nothing to clear, so no re-render is forced', () => {
    expect(clearFieldError(errors, 'title')).toBe(errors);
  });

  it('every input in the form clears its own message as it is edited', () => {
    const src = readFileSync(join(__dirname, '../../../src/frontend/CommitmentForm.tsx'), 'utf8');
    expect((src.match(/clearFieldError\(/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });
});

describe('gap hold: marking a commitment ready for re-acceptance (ADR 0022)', () => {
  it('uses the same minimum reason length as the server', () => {
    expect(READY_REASON_MIN).toBe(MIN_READY_REASON);
  });
  it('asks what was fixed and says how many characters were given', () => {
    expect(readyProblem('')).toBe('Say what was fixed, in at least 15 characters.');
    expect(readyProblem('too short')).toBe(
      'Say what was fixed, in at least 15 characters (9 so far).',
    );
    expect(readyProblem('Fixed the export columns')).toBeNull();
  });
  it('names the audit event in words', () => {
    expect(auditLabel('GAP_HOLD_RELEASED')).toBe('Ready for acceptance again');
  });
});
