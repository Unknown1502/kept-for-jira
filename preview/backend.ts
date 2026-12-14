/**
 * LOCAL PREVIEW ONLY. Builds an in-memory world (the same fakes the tests use) seeded with the
 * Northwind demo scenario, and answers UI calls with the REAL application code (`handleApiRequest`,
 * the event pipeline, the notification policy). Nothing here talks to Jira, JSM or Forge SQL.
 */
import { handleApiRequest } from '../src/application/api';
import { ingestJiraEvent, processQueueMessage } from '../src/application/event-pipeline';
import { loadDemoData } from '../src/application/demo-environment';
import type { CommitmentLink } from '../src/application/ports';
import type { LinkedIssueFact } from '../src/domain/forecast/forecast.types';
import { facts, issue, version } from '../tests/helpers/builders';
import { makeWorld } from '../tests/helpers/fakes';
import type { FakeWorld } from '../tests/helpers/fakes';

export type Role = 'editor' | 'viewer' | 'admin';
export const ACCOUNT: Record<Role, string> = {
  editor: 'acct-editor-1',
  viewer: 'acct-viewer-1',
  admin: 'acct-admin-1',
};

const slipped = (key: string, id: string, date: string): LinkedIssueFact =>
  issue({ issueId: id, issueKey: key, fixVersions: [version('4.2', date)] });

export interface Backend {
  world: FakeWorld;
  role: Role;
  host: { issueId: string; issueKey: string } | null;
  jira: Record<string, LinkedIssueFact>;
  /** Preview-only fault injection, to look at the loading, failed and Jira-unavailable states. */
  latencyMs: number;
  offline: boolean;
  jiraDown: boolean;
  invoke(name: string, payload: Record<string, unknown>): Promise<unknown>;
  /** Moves the PLAT-12 release date, then runs the REAL event pipeline for the resulting Jira event. */
  releaseEvent(date: string): Promise<string>;
}

let backend: Backend | null = null;
export const currentBackend = (): Backend => {
  if (backend === null) throw new Error('preview backend not initialised');
  return backend;
};

export async function createBackend(options: { seed?: boolean } = {}): Promise<Backend> {
  const seed = options.seed ?? true;
  let b!: Backend;
  const world = makeWorld();
  (world.deps as { simulatedJira?: boolean }).simulatedJira = true;
  world.editors.add(ACCOUNT.admin);
  for (const [key, id] of [
    ['PLAT-12', '10001'],
    ['PLAT-20', '10020'],
    ['PLAT-31', '10031'],
  ] as const) {
    world.behaviour.resolvable.set(key, { issueId: id, issueKey: key });
  }
  const jira: Record<string, LinkedIssueFact> = {
    'PLAT-12': slipped('PLAT-12', '10001', '2027-01-15'),
    'PLAT-20': issue({
      issueId: '10020',
      issueKey: 'PLAT-20',
      fixVersions: [version('4.3', '2027-02-10')],
    }),
    'PLAT-31': issue({
      issueId: '10031',
      issueKey: 'PLAT-31',
      fixVersions: [version('5.0', '2027-01-20')],
    }),
  };
  (world.deps as { facts: unknown }).facts = {
    read: (links: readonly CommitmentLink[]) =>
      Promise.resolve(
        (b as Backend | undefined)?.jiraDown === true
          ? {
              outcome: 'UNAVAILABLE' as const,
              fetchedAt: world.clock.now(),
              reason: 'FETCH_FAILED' as const,
              detail: 'Jira did not respond (preview: Jira unreachable).',
            }
          : facts(
              links.map((l) => ({ ...(jira[l.issueKey] as LinkedIssueFact), role: l.role })),
              { fetchedAt: world.clock.now() },
            ),
      ),
  };

  // The same admin-only load an administrator runs from Settings > Demo environment.
  if (seed) {
    const loaded = await loadDemoData(
      world.deps,
      { accountId: ACCOUNT.admin },
      { ownerAccountId: 'acct-owner-1' },
    );
    if (!loaded.ok) throw new Error(`preview seed: ${loaded.error.message}`);
  }
  world.sentNotifications.length = 0;

  b = {
    world,
    role: 'editor',
    host: null,
    jira,
    latencyMs: 0,
    offline: false,
    jiraDown: false,
    invoke: async (name, payload) => {
      if (b.latencyMs > 0) await new Promise((r) => setTimeout(r, b.latencyMs));
      if (b.offline) throw new Error('preview: the backend is unreachable');
      return handleApiRequest(world.deps, { accountId: ACCOUNT[b.role] }, name, payload, b.host);
    },
    async releaseEvent(date) {
      jira['PLAT-12'] = slipped('PLAT-12', '10001', date);
      const before = world.sentNotifications.length;
      world.clock.set('2026-12-12', new Date().toISOString().slice(11, 23));
      const ingested = await ingestJiraEvent(world.deps, 'avi:jira:updated:issue', {
        issue: { id: '10001', key: 'PLAT-12' },
        changelog: { id: String(Date.now()), items: [{ field: 'fixVersions' }] },
        timestamp: String(Date.now()),
        selfGenerated: false,
      });
      if (ingested.kind !== 'QUEUED') return `Event not queued: ${ingested.kind}`;
      const out = await processQueueMessage(world.deps, {
        v: 1,
        kind: 'EVENT',
        fingerprint: ingested.fingerprint,
      });
      const sent = world.sentNotifications.slice(before);
      return out.kind === 'DONE'
        ? `Jira event processed: ${String(out.recomputed)} commitment(s) re-evaluated; ${String(sent.length)} owner notification(s): ${
            sent.map((n) => `${n.customerName} ${n.fromStatus} → ${n.toStatus}`).join('; ') ||
            'none'
          }`
        : `Worker result: ${out.kind}`;
    },
  };
  backend = b;
  return b;
}
