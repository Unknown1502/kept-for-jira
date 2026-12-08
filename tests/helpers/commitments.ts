import { createDraft } from '../../src/domain/commitments/commitment.rules';
import type { CommitmentInput } from '../../src/domain/commitments/commitment.rules';
import type { Commitment, LifecycleState } from '../../src/domain/commitments/commitment.entity';
import { instant } from './builders';

export const TEST_ID = '3f2b8c1e-5d4a-4c6b-9e1f-0a2b3c4d5e6f';
export const ACTOR = 'acct-editor-1';
export const CREATED_AT = instant('2026-05-01T09:00:00Z');
export const LATER = instant('2026-05-02T09:00:00Z');

export function validInput(overrides: Partial<CommitmentInput> = {}): CommitmentInput {
  return {
    customerOrgId: 'org-100',
    customerName: 'Northwind Demo Co',
    title: 'SSO via SAML for all tenants',
    description: 'Synthetic promise used only in tests.',
    dueDate: '2026-09-30',
    graceDays: 0,
    arr: 12_000_000,
    consequence: 'Termination right if not delivered by the due date.',
    ownerAccountId: 'acct-owner-1',
    sourceRef: 'MSA §4.2',
    ...overrides,
  };
}

/** A DRAFT commitment built through the real constructor, optionally forced into another state. */
export function commitmentIn(
  state: LifecycleState = 'DRAFT',
  inputOverrides: Partial<CommitmentInput> = {},
): Commitment {
  const created = createDraft(validInput(inputOverrides), {
    id: TEST_ID,
    now: CREATED_AT,
    actor: ACTOR,
    isSynthetic: false,
  });
  if (!created.ok) throw new Error(`fixture invalid: ${created.error.message}`);
  // Reaching a state by construction (not via transitions) keeps lifecycle tests independent.
  return { ...created.value, lifecycleState: state };
}
