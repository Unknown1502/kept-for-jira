import { describe, expect, it } from 'vitest';

import { AUDIT_EVENT_TYPES, createAuditEvent } from '../../../../src/domain/audit/audit-event';
import { ACTOR, LATER, TEST_ID } from '../../../helpers/commitments';

const base = {
  id: '9a1c7d2e-1b3f-4a5c-8d6e-7f8091a2b3c4',
  commitmentId: TEST_ID,
  type: 'COMMITMENT_WAIVED' as const,
  actor: ACTOR,
  at: LATER,
  correlationId: 'corr-123',
};

describe('createAuditEvent', () => {
  it('serialises before/after canonically so identical changes produce identical rows', () => {
    const a = createAuditEvent({ ...base, before: { b: 1, a: 2 }, after: { z: 'x' } });
    const b = createAuditEvent({ ...base, before: { a: 2, b: 1 }, after: { z: 'x' } });
    expect(a.ok && a.value.beforeJson).toBe('{"a":2,"b":1}');
    expect(a).toEqual(b);
  });

  it('allows an event with no before/after (e.g. a link added)', () => {
    const r = createAuditEvent({ ...base, before: null, after: null });
    expect(r.ok && r.value.beforeJson).toBeNull();
    expect(r.ok && r.value.afterJson).toBeNull();
  });

  it('allows installation-level events that belong to no commitment', () => {
    const r = createAuditEvent({
      ...base,
      commitmentId: null,
      type: 'SETTINGS_CHANGED',
      before: null,
      after: { k: 1 },
    });
    expect(r.ok && r.value.commitmentId).toBeNull();
  });

  it('requires an actor and a correlation id so every change is attributable and traceable', () => {
    expect(createAuditEvent({ ...base, actor: '', before: null, after: null }).ok).toBe(false);
    expect(createAuditEvent({ ...base, correlationId: ' ', before: null, after: null }).ok).toBe(
      false,
    );
  });

  it('rejects a malformed commitment id and an unknown event type', () => {
    expect(
      createAuditEvent({ ...base, commitmentId: 'not-a-uuid', before: null, after: null }).ok,
    ).toBe(false);
    expect(
      createAuditEvent({ ...base, type: 'MADE_UP' as never, before: null, after: null }).ok,
    ).toBe(false);
  });

  it('rejects an oversized payload instead of silently truncating history', () => {
    const r = createAuditEvent({ ...base, before: null, after: { blob: 'x'.repeat(20_000) } });
    expect(r.ok).toBe(false);
  });

  it('rejects payloads that cannot be serialised unambiguously', () => {
    expect(createAuditEvent({ ...base, before: null, after: { a: undefined } }).ok).toBe(false);
    expect(createAuditEvent({ ...base, before: null, after: { a: Number.NaN } }).ok).toBe(false);
  });

  it('knows the event types the product audits', () => {
    for (const t of [
      'COMMITMENT_CREATED',
      'COMMITMENT_RENEGOTIATED',
      'COMMITMENT_WAIVED',
      'CUSTOMER_CONFIRMED',
      'GAP_REPORTED',
      'LINK_ADDED',
      'LINK_REMOVED',
      'RISK_STATUS_CHANGED',
    ]) {
      expect(AUDIT_EVENT_TYPES).toContain(t);
    }
  });
});
