/**
 * Test-only scenario for J2 (ADR 0022): a delivered commitment whose customer reported a gap.
 * Production code must never import from tests/.
 */
import { decideAcceptance } from '../../src/application/acceptance-service';
import { recomputeCommitment } from '../../src/application/recompute';
import { doneIssue } from './builders';
import type { FakeWorld } from './fakes';
import { activeLinkedCommitment, CUSTOMER, freshFacts, onTrackFacts } from './scenario';

/** The Done the customer rejected, the gap report, and the later redelivery (all on 2026-12-12). */
export const REJECTED_DONE_AT = '2026-12-12T09:00:00.000Z';
export const GAP_AT = '2026-12-12T11:00:00.000Z';
export const REDONE_AT = '2026-12-12T15:00:00.000Z';
export const GAP_NOTE = 'Export is missing columns';

/** PLAT-12 is Done; `resolvedAt` is when Jira says it was resolved. */
export function done(world: FakeWorld, resolvedAt: string | null) {
  return freshFacts(world, [
    doneIssue('2026-12-12', { issueId: '10001', issueKey: 'PLAT-12', resolvedAt }),
  ]);
}

export const run = async (world: FakeWorld, id: string) =>
  recomputeCommitment(world.deps, { commitmentId: id, trigger: 'jira', correlationId: 'c' });

export const at = (world: FakeWorld, time: string): void => {
  world.clock.set('2026-12-12', time);
};

export const rows = (world: FakeWorld) =>
  [...world.acceptances.values()].sort((a, b) => a.deliveryCycle - b.deliveryCycle);

export const auditCount = (world: FakeWorld, type: string): number =>
  world.audit.filter((a) => a.type === type).length;

/** Delivered, the customer is asked (cycle 1), then reports a gap at 11:00. Cycle 2 is now ACTIVE. */
export async function gapped() {
  const s = await activeLinkedCommitment();
  const { world, commitment } = s;
  at(world, '10:00:00');
  world.behaviour.facts = () => done(world, REJECTED_DONE_AT);
  const first = await run(world, commitment.id);
  if (!first.ok) throw new Error(first.error.code);
  const requestKey = rows(world)[0]?.jsmRequestKey ?? '';
  at(world, '11:00:00');
  const decided = await decideAcceptance(world.deps, CUSTOMER, requestKey, 'REPORT_GAP', GAP_NOTE);
  if (!decided.ok) throw new Error(decided.error.code);
  return { ...s, requestKey, id: commitment.id };
}

/** The work is reopened, then completed again after the gap report. */
export async function redeliver(world: FakeWorld, id: string): Promise<void> {
  world.behaviour.facts = () => onTrackFacts(world);
  at(world, '13:00:00');
  await run(world, id);
  world.behaviour.facts = () => done(world, REDONE_AT);
  at(world, '15:30:00');
  const r = await run(world, id);
  if (!r.ok) throw new Error(r.error.code);
}
