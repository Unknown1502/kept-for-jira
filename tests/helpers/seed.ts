import { transition } from '../../src/domain/commitments/commitment.lifecycle';
import { createDraft } from '../../src/domain/commitments/commitment.rules';
import { deterministicUuid } from '../../src/domain/shared/ids';
import { ok } from '../../src/domain/shared/result';
import type { Result } from '../../src/domain/shared/result';
import type { Caller, Deps } from '../../src/application/ports';
import { reserveThrough } from '../../src/application/references';
import { persistChange, requireAdmin } from '../../src/application/support';

/** Synthetic scenario "Northwind Analytics" (research PDF, section 15). All names are fictional. */
export const DEMO_VENDOR_NAME = 'Northwind Analytics';

interface SeedRow {
  readonly ref: string;
  /** The Jira epic the promise is linked to (PRIMARY), or null: C-103 has no planned work. */
  readonly issueKey: string | null;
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
    issueKey: 'PLAT-12',
    customerName: 'Acme Health',
    title: 'Scheduled PDF reports',
    dueDate: '2027-01-31',
    arrMinor: 24_000_000,
    consequence: 'Termination right if more than 30 days late',
  },
  {
    ref: 'C-104',
    issueKey: 'PLAT-12',
    customerName: 'Globex Logistics',
    title: 'Scheduled PDF reports',
    dueDate: '2027-03-15',
    arrMinor: 18_000_000,
    consequence: null,
  },
  {
    ref: 'C-102',
    issueKey: 'PLAT-20',
    customerName: 'Globex Logistics',
    title: 'Bulk CSV import of shipment manifests',
    dueDate: '2027-02-15',
    arrMinor: null,
    consequence: null,
  },
  {
    ref: 'C-103',
    issueKey: null,
    customerName: 'Initech',
    title: 'Multi-currency invoicing',
    dueDate: '2027-03-01',
    arrMinor: 9_500_000,
    consequence: null,
  },
  {
    ref: 'C-105',
    issueKey: 'PLAT-31',
    customerName: 'Umbrella Retail',
    title: 'Custom report branding',
    dueDate: '2026-12-10',
    arrMinor: 6_000_000,
    consequence: null,
  },
];

/**
 * The id of a seeded row. Deterministic (so a repeated or interrupted load finds what it created)
 * and namespaced by a reset GENERATION: a reset moves to the next generation, so a reload never
 * reuses an id whose append-only history (audit, evaluations, notification claims) is retained.
 * Generation 0 keeps the original v1 ids.
 */
export function demoCommitmentId(ref: string, generation = 0): string {
  return deterministicUuid(
    generation === 0
      ? `kept-demo-seed:v1:${ref}`
      : `kept-demo-seed:v1:g${String(generation)}:${ref}`,
  );
}

export interface SeedSummary {
  readonly created: readonly string[];
  readonly alreadyPresent: readonly string[];
}

/**
 * Creates the synthetic ledger rows with two server-controlled ownership markers: the
 * `isSynthetic` flag (no API lets a client set it) and a deterministic seed id. Running it twice
 * creates nothing new. Administrators only. It does not touch Jira; `loadDemoData` links the rows
 * (demo-environment.ts, docs/DEMO_SCENARIO.md).
 */
export async function seedDemoScenario(
  deps: Deps,
  caller: Caller,
  ownerAccountId: string,
  /** Optional per-reference owners (the source names an owner only for some promises). */
  owners: Readonly<Record<string, string>> = {},
  generation = 0,
): Promise<Result<SeedSummary>> {
  const allowed = await requireAdmin(
    deps,
    caller,
    'Only Jira administrators can load or reset demo data.',
  );
  if (!allowed.ok) return allowed;

  const created: string[] = [];
  const alreadyPresent: string[] = [];
  for (const row of DEMO_ROWS) {
    const id = demoCommitmentId(row.ref, generation);
    if ((await deps.commitments.getById(id)) !== null) {
      // Recovery of an interrupted load: the counter step may not have run.
      await reserveThrough(deps, row.ref, caller.accountId);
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
