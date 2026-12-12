import { transition } from '../domain/commitments/commitment.lifecycle';
import { createDraft } from '../domain/commitments/commitment.rules';
import { deterministicUuid } from '../domain/shared/ids';
import { ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import type { Caller, Deps } from './ports';
import { reserveThrough } from './references';
import { persistChange, requireEditor } from './support';

/** Synthetic scenario "Northwind Analytics" (research PDF, section 15). All names are fictional. */
interface SeedRow {
  readonly ref: string;
  readonly customerName: string;
  readonly title: string;
  readonly dueDate: string;
  /** `null`: the source gives no ARR (shown as "Not in source"). */
  readonly arrMinor: number | null;
  readonly consequence: string | null;
}

export const DEMO_ROWS: readonly SeedRow[] = [
  {
    ref: 'C-101',
    customerName: 'Acme Health',
    title: 'Scheduled PDF reports',
    dueDate: '2027-01-31',
    arrMinor: 24_000_000,
    consequence: 'Termination right if more than 30 days late',
  },
  {
    ref: 'C-104',
    customerName: 'Globex Logistics',
    title: 'Scheduled PDF reports',
    dueDate: '2027-03-15',
    arrMinor: 18_000_000,
    consequence: null,
  },
  {
    ref: 'C-102',
    customerName: 'Globex Logistics',
    title: 'Bulk CSV import of shipment manifests',
    dueDate: '2027-02-15',
    arrMinor: null,
    consequence: null,
  },
  {
    ref: 'C-103',
    customerName: 'Initech',
    title: 'Multi-currency invoicing',
    dueDate: '2027-03-01',
    arrMinor: 9_500_000,
    consequence: null,
  },
  {
    ref: 'C-105',
    customerName: 'Umbrella Retail',
    title: 'Custom report branding',
    dueDate: '2026-12-10',
    arrMinor: 6_000_000,
    consequence: null,
  },
];

export interface SeedSummary {
  readonly created: readonly string[];
  readonly alreadyPresent: readonly string[];
}

/**
 * Seeder v1: creates the synthetic ledger rows (flagged `isSynthetic`, so they stay out of real
 * exposure analytics) with deterministic ids, so running it twice creates nothing new. It does not
 * touch Jira: linking to real issues needs a provisioned site (see docs/DEMO_SCENARIO.md).
 */
export async function seedDemoScenario(
  deps: Deps,
  caller: Caller,
  ownerAccountId: string,
  /** Optional per-reference owners (the source names an owner only for some promises). */
  owners: Readonly<Record<string, string>> = {},
): Promise<Result<SeedSummary>> {
  const allowed = await requireEditor(deps, caller);
  if (!allowed.ok) return allowed;

  const created: string[] = [];
  const alreadyPresent: string[] = [];
  for (const row of DEMO_ROWS) {
    const id = deterministicUuid(`kept-demo-seed:v1:${row.ref}`);
    if ((await deps.commitments.getById(id)) !== null) {
      alreadyPresent.push(row.ref);
      continue;
    }
    const draft = createDraft(
      {
        customerName: row.customerName,
        title: row.title,
        dueDate: row.dueDate,
        arr: row.arrMinor,
        consequence: row.consequence,
        ownerAccountId: owners[row.ref] ?? ownerAccountId,
        sourceRef: `DEMO ${row.ref}`,
      },
      { id, now: deps.clock.now(), actor: caller.accountId, isSynthetic: true, reference: row.ref },
    );
    if (!draft.ok) return draft;
    const active = transition(draft.value, {
      type: 'ACTIVATE',
      actor: caller.accountId,
      at: deps.clock.now(),
    });
    if (!active.ok) return active;
    await persistChange(deps, {
      commitment: active.value.commitment,
      expectedRowVersion: null,
      audit: {
        type: 'COMMITMENT_CREATED',
        actor: caller.accountId,
        before: null,
        after: { ref: row.ref, synthetic: true },
        correlationId: deps.ids(),
      },
    });
    await reserveThrough(deps, row.ref, caller.accountId);
    created.push(row.ref);
  }
  return ok({ created, alreadyPresent });
}
