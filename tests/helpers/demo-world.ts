/**
 * The Northwind Analytics demo scenario (research PDF pp. 40-42; v2 design oracle), built on the
 * REAL application code over in-memory fakes. Used by the oracle tests and by the local preview.
 * Demo clock: Dec 16, 2026. Jira and JSM are simulated here and labelled as simulated in the UI.
 * Values the source does not give are not invented: owners of C-102..C-105 are placeholder
 * accounts the UI shows as "Not in source"; C-102 has no ARR; request keys are never displayed.
 */
import { ingestJiraEvent, processQueueMessage } from '../../src/application/event-pipeline';
import { addLink } from '../../src/application/ledger-service';
import { VENDOR_NAME_KEY } from '../../src/application/presentation/portal-view';
import type { CommitmentLink } from '../../src/application/ports';
import { recomputeCommitment } from '../../src/application/recompute';
import { DEMO_ROWS, DEMO_VENDOR_NAME, demoCommitmentId, seedDemoScenario } from './seed';
import { checkTransition } from '../../src/application/workflow-guard';
import type { TransitionCheck } from '../../src/application/workflow-guard';
import type { LinkedIssueFact } from '../../src/domain/forecast/forecast.types';
import { dateOnly, facts, issue, unavailableIssue, version } from './builders';
import { makeClock, makeWorld } from './fakes';
import type { FakeWorld } from './fakes';

export const DEMO = {
  editor: 'acct-demo-editor',
  viewer: 'acct-demo-viewer',
  admin: 'acct-demo-admin',
  customer: 'acct-globex-contact',
  acmeCsm: 'acct-acme-csm',
  ownerNotInSource: 'acct-owner-not-in-source',
} as const;

export const DEMO_DAY = '2026-12-16';

/** Display names the preview's User component shows for demo accounts (provenance wording). */
export const DEMO_ACCOUNT_LABELS: Readonly<Record<string, string>> = {
  [DEMO.editor]: 'You, Commitment editor (demo)',
  [DEMO.viewer]: 'Internal viewer (demo)',
  [DEMO.admin]: 'Jira admin (demo)',
  [DEMO.customer]: 'Globex Logistics contact, JSM customer (demo)',
  [DEMO.acmeCsm]: 'Acme CSM (role only; name not in source)',
  [DEMO.ownerNotInSource]: 'Not in source',
};

/** Seed id of a demo row in generation 0 (a fresh install that has never been reset). */
export const REF_ID = (ref: string): string => demoCommitmentId(ref, 0);

const VERSION_42 = '20042';
const VERSION_43 = '20043';

export interface DemoJira {
  issues: Record<string, LinkedIssueFact>;
  unavailable: boolean;
}

export interface DemoWorld {
  readonly world: FakeWorld;
  readonly jira: DemoJira;
  /** The last simulated-event message, for the live region. */
  log: string[];
}

function plat12(release: string): LinkedIssueFact {
  return issue({ issueId: '10001', issueKey: 'PLAT-12', fixVersions: [version('4.2', release)] });
}

export interface DemoWorldOptions {
  /** The calendar day of the fake clock. Defaults to the oracle date, 2026-12-16. */
  readonly realDay?: string;
}

export async function createDemoWorld(options: DemoWorldOptions = {}): Promise<DemoWorld> {
  const world = makeWorld({ clock: makeClock(options.realDay ?? DEMO_DAY, '09:00:00') });
  world.editors.clear();
  world.editors.add(DEMO.editor);
  world.editors.add(DEMO.admin);
  world.admins.add(DEMO.admin);
  world.behaviour.reporterAccountId = DEMO.customer;
  for (const [key, id] of [
    ['PLAT-12', '10001'],
    ['PLAT-20', '10020'],
    ['PLAT-31', '10031'],
  ] as const) {
    world.behaviour.resolvable.set(key, { issueId: id, issueKey: key });
  }
  world.resolver.versions.set(VERSION_42, ['10001']);
  world.resolver.versions.set(VERSION_43, ['10020']);

  const jira: DemoJira = {
    unavailable: false,
    issues: {
      'PLAT-12': plat12('2027-01-15'),
      'PLAT-20': issue({
        issueId: '10020',
        issueKey: 'PLAT-20',
        fixVersions: [version('4.3', '2027-02-10')],
      }),
      // In progress, no dates (source).
      'PLAT-31': { ...issue({ issueId: '10031', issueKey: 'PLAT-31' }), statusName: 'In Progress' },
    },
  };
  (world.deps as { facts: unknown }).facts = {
    read: (links: readonly CommitmentLink[]) => {
      if (jira.unavailable) {
        return Promise.resolve({
          outcome: 'UNAVAILABLE',
          fetchedAt: world.clock.now(),
          reason: 'FETCH_FAILED',
          detail: 'Jira did not respond.',
        });
      }
      return Promise.resolve(
        facts(
          links.map((l) => {
            const f = jira.issues[l.issueKey];
            return f === undefined
              ? { ...unavailableIssue('NOT_FOUND'), issueId: l.issueId, issueKey: l.issueKey }
              : { ...f, role: l.role };
          }),
          { fetchedAt: world.clock.now() },
        ),
      );
    },
  };

  // Test fixture only: the Northwind rows are created, linked and evaluated here. Nothing in the
  // shipped app can do this (there is no demo loader, seeder or demo clock in production).
  const admin = { accountId: DEMO.admin };
  await world.deps.settings.set(VENDOR_NAME_KEY, DEMO_VENDOR_NAME, DEMO.admin, world.clock.now());
  const seeded = await seedDemoScenario(world.deps, admin, DEMO.ownerNotInSource, {
    'C-101': DEMO.acmeCsm,
  });
  if (!seeded.ok) throw new Error(`demo seed: ${seeded.error.message}`);
  for (const row of DEMO_ROWS) {
    const id = demoCommitmentId(row.ref, 0);
    if (row.issueKey !== null) {
      const linked = await addLink(world.deps, admin, id, row.issueKey, 'PRIMARY');
      if (!linked.ok) throw new Error(`demo link: ${linked.error.message}`);
    }
    const r = await recomputeCommitment(world.deps, {
      commitmentId: id,
      trigger: 'demo_load',
      correlationId: `fixture-${row.ref}`,
    });
    if (!r.ok) throw new Error(`demo evaluate: ${r.error.message}`);
  }
  world.sentNotifications.length = 0;
  world.queued.length = 0;
  return { world, jira, log: [] };
}

async function runEvent(
  d: DemoWorld,
  name: Parameters<typeof ingestJiraEvent>[1],
  payload: unknown,
): Promise<number> {
  const r = await ingestJiraEvent(d.world.deps, name, payload);
  if (r.kind !== 'QUEUED') return 0;
  const out = await processQueueMessage(d.world.deps, {
    v: 1,
    kind: 'EVENT',
    fingerprint: r.fingerprint,
  });
  return out.kind === 'DONE' ? out.recomputed : 0;
}

let seq = 1;
const stamp = (): string => String(Date.parse(`${DEMO_DAY}T10:00:00.000Z`) + seq++ * 1000);

/** Simulated Jira event: version 4.2 now releases Feb 12, 2027 (demo step 3). */
export async function simulateVersionMove(d: DemoWorld): Promise<string> {
  d.jira.issues['PLAT-12'] = plat12('2027-02-12');
  const n = await runEvent(d, 'avi:jira:updated:version', {
    version: { id: VERSION_42 },
    timestamp: stamp(),
  });
  const msg = `Simulated Jira event: version 4.2 now releases Feb 12, 2027. Kept re-evaluated ${String(n)} commitments on PLAT-12.`;
  d.log.push(msg);
  return msg;
}

/** Simulated Jira transition: Won't Do on PLAT-20 (demo step 6). Returns the validator decision. */
export async function simulateWontDo(d: DemoWorld): Promise<TransitionCheck> {
  const r = await checkTransition(d.world.deps, '10020');
  d.log.push(
    r.allowed
      ? "Simulated: Won't Do on PLAT-20 went through (no active commitment)."
      : "Simulated: Jira refused Won't Do on PLAT-20 with Kept's message.",
  );
  return r;
}

/** Simulated Jira events: PLAT-20 resolved and version 4.3 released, on the demo clock (step 7, C6). */
export async function simulateResolvePlat20(d: DemoWorld): Promise<string> {
  d.jira.issues['PLAT-20'] = {
    ...issue({
      issueId: '10020',
      issueKey: 'PLAT-20',
      isDone: true,
      resolutionDate: DEMO_DAY,
      fixVersions: [version('4.3', DEMO_DAY, true)],
    }),
    statusName: 'Done',
  };
  await runEvent(d, 'avi:jira:updated:issue', {
    issue: { id: '10020', key: 'PLAT-20' },
    changelog: { id: 'demo-resolve', items: [{ field: 'status' }, { field: 'resolution' }] },
    timestamp: stamp(),
  });
  await runEvent(d, 'avi:jira:released:version', {
    version: { id: VERSION_43 },
    timestamp: stamp(),
  });
  const msg =
    'Simulated Jira events: PLAT-20 resolved and version 4.3 released on Dec 16, 2026. C-102 is delivered and waits for the customer.';
  d.log.push(msg);
  return msg;
}

/** Simulated outage: Jira stops answering; the next evaluation makes every linked promise Unknown. */
export async function simulateJiraUnavailable(d: DemoWorld, down: boolean): Promise<string> {
  d.jira.unavailable = down;
  for (const ref of ['C-101', 'C-102', 'C-103', 'C-104', 'C-105']) {
    await recomputeCommitment(d.world.deps, {
      commitmentId: REF_ID(ref),
      trigger: 'manual_reevaluate',
      correlationId: 'demo-outage',
    });
  }
  const msg = down
    ? 'Simulated: Jira did not respond. Forecasts are Unknown, never shown as on track.'
    : 'Simulated: Jira answers again. Forecasts are back.';
  d.log.push(msg);
  return msg;
}

/** The request key Kept recorded for C-102's acceptance request (internal; never displayed). */
export async function demoRequestKey(d: DemoWorld): Promise<string | null> {
  const a = await d.world.deps.acceptances.getByCommitmentCycle(REF_ID('C-102'), 1);
  return a?.jsmRequestKey ?? null;
}

/** Brings a fresh world to the state of demo step `n` (1-9) by replaying the script. */
export async function demoAtStep(n: number): Promise<DemoWorld> {
  const d = await createDemoWorld();
  if (n >= 3) await simulateVersionMove(d);
  if (n >= 6) await simulateWontDo(d);
  if (n >= 7) await simulateResolvePlat20(d);
  if (n >= 9) {
    const key = await demoRequestKey(d);
    if (key !== null) {
      const { confirmDelivery } = await import('../../src/application/presentation/portal-view');
      await confirmDelivery(d.world.deps, { accountId: DEMO.customer }, key);
    }
  }
  return d;
}

export { dateOnly };
