import { describe, expect, it } from 'vitest';

import {
  createDraft,
  customerKey,
  applyEdit,
  changeNeedsReason,
  recordEvaluationStatus,
} from '../../../../src/domain/commitments/commitment.rules';
import {
  ACTOR,
  CREATED_AT,
  LATER,
  TEST_ID,
  commitmentIn,
  validInput,
} from '../../../helpers/commitments';

const meta = { id: TEST_ID, now: CREATED_AT, actor: ACTOR, isSynthetic: false };

describe('createDraft', () => {
  it('creates a DRAFT with safe defaults and bookkeeping', () => {
    const r = createDraft(validInput(), meta);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toMatchObject({
      id: TEST_ID,
      lifecycleState: 'DRAFT',
      riskStatus: 'UNKNOWN',
      deliveryCycle: 1,
      rowVersion: 1,
      activatedAt: null,
      isSynthetic: false,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      createdBy: ACTOR,
      updatedBy: ACTOR,
      dueDate: '2026-09-30',
      arr: 12_000_000,
    });
  });

  it('trims text and treats blank optional fields as absent', () => {
    const r = createDraft(
      validInput({
        title: '  Padded title  ',
        description: '   ',
        consequence: '',
        sourceRef: ' ',
        customerOrgId: '  ',
      }),
      meta,
    );
    expect(r.ok && r.value.title).toBe('Padded title');
    expect(r.ok && r.value.description).toBeNull();
    expect(r.ok && r.value.consequence).toBeNull();
    expect(r.ok && r.value.sourceRef).toBeNull();
    expect(r.ok && r.value.customerOrgId).toBeNull();
  });

  it('accepts ARR as a digit string (what Forge SQL returns for BIGINT)', () => {
    const r = createDraft(validInput({ arr: '5000000' }), meta);
    expect(r.ok && r.value.arr).toBe(5_000_000);
  });

  it('can create flagged synthetic demo records', () => {
    const r = createDraft(validInput(), { ...meta, isSynthetic: true });
    expect(r.ok && r.value.isSynthetic).toBe(true);
  });

  describe('rejects invalid input with a field-specific error', () => {
    const cases: [string, Partial<ReturnType<typeof validInput>>, string][] = [
      ['empty title', { title: '  ' }, 'title'],
      ['over-long title', { title: 'x'.repeat(256) }, 'title'],
      ['empty customer', { customerName: '' }, 'customerName'],
      ['over-long customer', { customerName: 'x'.repeat(256) }, 'customerName'],
      ['over-long org id', { customerOrgId: 'x'.repeat(65) }, 'customerOrgId'],
      ['malformed due date', { dueDate: '2026-02-30' }, 'dueDate'],
      ['timestamp as due date', { dueDate: '2026-09-30T00:00:00Z' }, 'dueDate'],
      ['implausibly early due date', { dueDate: '1999-12-31' }, 'dueDate'],
      ['implausibly late due date', { dueDate: '2101-01-01' }, 'dueDate'],
      ['negative grace', { graceDays: -1 }, 'graceDays'],
      ['fractional grace', { graceDays: 1.5 }, 'graceDays'],
      ['grace beyond a year', { graceDays: 366 }, 'graceDays'],
      ['float ARR', { arr: 10.5 }, 'arr'],
      ['negative ARR', { arr: -1 }, 'arr'],
      ['non-numeric ARR', { arr: 'lots' }, 'arr'],
      ['missing owner', { ownerAccountId: '' }, 'ownerAccountId'],
      ['owner with illegal characters', { ownerAccountId: 'bob@example.com' }, 'ownerAccountId'],
      ['over-long consequence', { consequence: 'x'.repeat(1001) }, 'consequence'],
      ['over-long source ref', { sourceRef: 'x'.repeat(501) }, 'sourceRef'],
      ['over-long description', { description: 'x'.repeat(5001) }, 'description'],
    ];
    it.each(cases)('%s', (_name, override, field) => {
      const r = createDraft(validInput(override), meta);
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.error.code).toBe('VALIDATION_FAILED');
      expect(r.error.field).toBe(field);
    });
  });

  it('never echoes ARR or free text back in an error message', () => {
    const r = createDraft(
      validInput({ arr: 'secret-looking-777', description: 'x'.repeat(5001) }),
      meta,
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.message).not.toMatch(/777|secret/);
  });
});

describe('customerKey: one identity per real customer', () => {
  it('prefers the JSM organization id', () => {
    expect(customerKey('org-42', 'Anything')).toBe('org:org-42');
    expect(customerKey('org-42', 'Renamed Inc')).toBe(customerKey('org-42', 'Anything'));
  });

  it('falls back to a normalised name: case, whitespace and unicode form do not split a customer', () => {
    expect(customerKey(null, 'Northwind Demo Co')).toBe('name:northwind demo co');
    expect(customerKey(null, '  NORTHWIND   demo co ')).toBe(
      customerKey(null, 'Northwind Demo Co'),
    );
    expect(customerKey(null, 'Café Sample')).toBe(customerKey(null, 'Café Sample'));
  });

  it('does not conflate an org id with a name that happens to match', () => {
    expect(customerKey('northwind', 'x')).not.toBe(customerKey(null, 'northwind'));
  });
});

describe('applyEdit', () => {
  it('lets a DRAFT be edited freely without a reason', () => {
    const r = applyEdit(
      commitmentIn('DRAFT'),
      { title: 'Better title', arr: 1_000 },
      { actor: 'acct-2', now: LATER },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.commitment).toMatchObject({
      title: 'Better title',
      arr: 1_000,
      rowVersion: 2,
      updatedBy: 'acct-2',
      updatedAt: LATER,
    });
    expect(r.value.change.kind).toBe('UPDATED');
  });

  it('is a no-op (no version bump, no audit) when nothing actually changes', () => {
    const c = commitmentIn('DRAFT');
    const r = applyEdit(c, { title: c.title, dueDate: c.dueDate }, { actor: 'acct-2', now: LATER });
    expect(r.ok && r.value.change.kind).toBe('NONE');
    expect(r.ok && r.value.commitment).toBe(c);
  });

  it('requires a reason to renegotiate commercial terms of an ACTIVE promise', () => {
    const missing = applyEdit(
      commitmentIn('ACTIVE'),
      { dueDate: '2026-12-31' },
      { actor: ACTOR, now: LATER },
    );
    expect(missing.ok).toBe(false);
    expect(!missing.ok && missing.error.code).toBe('REASON_REQUIRED');

    const blank = applyEdit(
      commitmentIn('ACTIVE'),
      { arr: 1 },
      { actor: ACTOR, now: LATER, reason: '   ' },
    );
    expect(blank.ok).toBe(false);
  });

  it.each([
    ['dueDate', { dueDate: '2026-12-31' }],
    ['graceDays', { graceDays: 10 }],
    ['arr', { arr: 99 }],
    ['title', { title: 'Reworded promise' }],
    ['customerName', { customerName: 'Contoso Sample Ltd' }],
    ['customerOrgId', { customerOrgId: 'org-999' }],
  ] as const)('treats a change to %s on an ACTIVE promise as a renegotiation', (field, patch) => {
    const c = commitmentIn('ACTIVE');
    const r = applyEdit(c, patch, { actor: ACTOR, now: LATER, reason: 'Agreed in QBR.' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.change.kind).toBe('RENEGOTIATED');
    expect(r.value.change.changedFields).toEqual([field]);
    expect(r.value.change.reason).toBe('Agreed in QBR.');
    expect(r.value.change.before).toHaveProperty(field);
    expect(r.value.change.after).toHaveProperty(field);
  });

  it('flags re-evaluation when the date maths changes', () => {
    const date = applyEdit(
      commitmentIn('ACTIVE'),
      { dueDate: '2026-12-31' },
      { actor: ACTOR, now: LATER, reason: 'r' },
    );
    const grace = applyEdit(
      commitmentIn('ACTIVE'),
      { graceDays: 3 },
      { actor: ACTOR, now: LATER, reason: 'r' },
    );
    const text = applyEdit(
      commitmentIn('ACTIVE'),
      { consequence: 'New wording' },
      { actor: ACTOR, now: LATER },
    );
    expect(date.ok && date.value.change.requiresReevaluation).toBe(true);
    expect(grace.ok && grace.value.change.requiresReevaluation).toBe(true);
    expect(text.ok && text.value.change.requiresReevaluation).toBe(false);
  });

  it('allows routine, non-commercial edits to an ACTIVE promise without a reason', () => {
    const r = applyEdit(
      commitmentIn('ACTIVE'),
      {
        ownerAccountId: 'acct-owner-2',
        consequence: 'Updated consequence',
        sourceRef: 'MSA §4.3',
        description: 'More detail',
      },
      { actor: ACTOR, now: LATER },
    );
    expect(r.ok && r.value.change.kind).toBe('UPDATED');
  });

  it('still validates the new values', () => {
    const r = applyEdit(commitmentIn('DRAFT'), { arr: -5 }, { actor: ACTOR, now: LATER });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.field).toBe('arr');
  });

  it.each(['FULFILLED', 'WAIVED'] as const)('freezes a %s commitment', (state) => {
    const r = applyEdit(
      commitmentIn(state),
      { title: 'Nope' },
      { actor: ACTOR, now: LATER, reason: 'r' },
    );
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.code).toBe('IMMUTABLE_IN_STATE');
  });

  it('refreshes the derived customer key when the customer changes', () => {
    const r = applyEdit(
      commitmentIn('DRAFT'),
      { customerName: 'Contoso Sample Ltd', customerOrgId: null },
      { actor: ACTOR, now: LATER },
    );
    expect(r.ok && r.value.commitment.customerKey).toBe('name:contoso sample ltd');
  });

  it('cannot be used to smuggle in lifecycle, risk status or version via the patch', () => {
    const sneaky = {
      lifecycleState: 'FULFILLED',
      riskStatus: 'ON_TRACK',
      rowVersion: 99,
      deliveryCycle: 9,
    };
    const r = applyEdit(
      commitmentIn('DRAFT'),
      { ...sneaky, title: 'Legit change' },
      { actor: ACTOR, now: LATER },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.commitment).toMatchObject({
      lifecycleState: 'DRAFT',
      riskStatus: 'UNKNOWN',
      rowVersion: 2,
      deliveryCycle: 1,
    });
  });
});

describe('recordEvaluationStatus: forecast output is engine-owned, never hand-edited', () => {
  it('updates the cached risk status on an open commitment without touching the row version', () => {
    const c = commitmentIn('ACTIVE');
    const r = recordEvaluationStatus(c, 'AT_RISK');
    expect(r.ok && r.value.riskStatus).toBe('AT_RISK');
    expect(r.ok && r.value.rowVersion).toBe(c.rowVersion);
  });

  it.each(['DRAFT', 'FULFILLED', 'WAIVED'] as const)(
    'refuses to evaluate a %s commitment',
    (state) => {
      expect(recordEvaluationStatus(commitmentIn(state), 'ON_TRACK').ok).toBe(false);
    },
  );
});

describe('changeNeedsReason', () => {
  it.each(['dueDate', 'graceDays', 'arr', 'title', 'customerName', 'customerOrgId'])(
    'an open commitment needs a reason to change %s',
    (field) => {
      expect(changeNeedsReason('ACTIVE', [field])).toBe(true);
      expect(changeNeedsReason('DELIVERED_PENDING_ACCEPTANCE', [field])).toBe(true);
    },
  );

  it('a Draft, or a change to non-commercial fields only, needs none', () => {
    expect(changeNeedsReason('DRAFT', ['arr', 'dueDate'])).toBe(false);
    expect(changeNeedsReason('ACTIVE', ['description', 'consequence', 'sourceRef'])).toBe(false);
    expect(changeNeedsReason('ACTIVE', [])).toBe(false);
  });

  it('agrees with applyEdit: ARR alone on an active commitment is refused without a reason', () => {
    const c = commitmentIn('ACTIVE');
    const refused = applyEdit(c, { arr: 4_242_00 }, { actor: 'acct-2', now: LATER });
    expect(refused.ok).toBe(false);
    expect(changeNeedsReason(c.lifecycleState, ['arr'])).toBe(true);
    const allowed = applyEdit(
      c,
      { arr: 4_242_00 },
      { actor: 'acct-2', now: LATER, reason: 'Corrected after the renewal call' },
    );
    expect(allowed.ok).toBe(true);
  });
});
