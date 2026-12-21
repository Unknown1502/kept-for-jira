import type { Deps } from '../../src/application/ports';
import type { FakeWorld } from './fakes';

/** Port methods that only read. Anything else on a guarded port is recorded and refused. */
const READ_ONLY = new Set([
  'getById',
  'list',
  'listOpen',
  'listActive',
  'commitmentIdsForIssue',
  'latest',
  'get',
  'listByCommitment',
  'read',
  'resolve',
  'search',
  'discover',
  'getMany',
  'isEditor',
  'isJiraAdmin',
  'now',
  'today',
  'info',
  'warn',
  'error',
]);

export interface Guarded {
  readonly deps: Deps;
  /** `port.method` of every call that is not a pure read (each was also refused). */
  readonly violations: string[];
  /** Every call made, to prove the guard actually saw traffic. */
  readonly calls: string[];
}

/**
 * Wraps every port of `deps` so that a write-capable method (insert, update, append, claim, set,
 * enqueue, notifyOwner, write, createRequest, add, remove, markSent, settle*...) throws and is
 * recorded. `ids` (the id minter) is also refused: a read-only operation has no use for new ids.
 */
export function guardDeps(deps: Deps): Guarded {
  const violations: string[] = [];
  const calls: string[] = [];
  const wrapped: Record<string, unknown> = {};
  for (const [port, value] of Object.entries(deps)) {
    if (port === 'ids') {
      wrapped[port] = () => {
        violations.push('ids');
        throw new Error('read-only operation minted an id');
      };
      continue;
    }
    if (typeof value !== 'object' || value === null) {
      wrapped[port] = value;
      continue;
    }
    const methods: Record<string, unknown> = {};
    for (const [name, fn] of Object.entries(value as Record<string, unknown>)) {
      if (typeof fn !== 'function') continue;
      methods[name] = (...args: unknown[]) => {
        calls.push(`${port}.${name}`);
        if (!READ_ONLY.has(name)) {
          violations.push(`${port}.${name}`);
          throw new Error(`read-only operation called ${port}.${name}`);
        }
        return (fn as (...a: unknown[]) => unknown).apply(value, args);
      };
    }
    wrapped[port] = methods;
  }
  return { deps: wrapped as unknown as Deps, violations, calls };
}

/** A deep, comparable copy of everything the fake backend persists. */
export function snapshot(world: FakeWorld): string {
  return JSON.stringify({
    commitments: [...world.commitments.entries()],
    links: [...world.links.entries()],
    evaluations: world.evaluations,
    audit: world.audit,
    pendingAudit: [...world.pendingAudit.entries()],
    pendingSettingsAudit: world.pendingSettingsAudit,
    notifications: [...world.notifications.entries()],
    acceptances: [...world.acceptances.entries()],
    claims: [...world.claims.entries()],
    settings: [...world.settings.entries()],
    sentNotifications: world.sentNotifications,
    properties: [...world.properties.entries()],
    queued: world.queued,
    gatewayCalls: world.gatewayCalls,
  });
}
