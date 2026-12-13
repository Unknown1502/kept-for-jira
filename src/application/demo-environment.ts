import type { Commitment } from '../domain/commitments/commitment.entity';
import { isOpenLifecycleState } from '../domain/commitments/commitment.entity';
import { conflict, validationError } from '../domain/shared/domain-error';
import { err, ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import { deterministicUuid } from '../domain/shared/ids';
import { parseInstant } from '../domain/shared/dates';
import { DEMO_CLOCK_LABEL, DEMO_REFERENCE_DATE, readDemoClock } from './demo-clock';
import { getDisplaySettings } from './display-settings';
import { PersistenceError } from './errors';
import { syncIssueProperty } from './issue-property-sync';
import { addLink } from './ledger-service';
import type { Caller, Deps } from './ports';
import { formatDate } from './presentation/format';
import { VENDOR_NAME_KEY } from './presentation/portal-view';
import { dayOf } from './presentation/portfolio';
import { recomputeCommitment } from './recompute';
import { DEMO_ROWS, DEMO_VENDOR_NAME, demoCommitmentId, seedDemoScenario } from './seed';
import { updateSettings } from './settings-service';
import { appendAudit, requireAdmin, settlePendingFor } from './support';

/**
 * The administrator's demo environment (ADR 0011): load the synthetic Northwind Analytics scenario,
 * report honestly what is and is not ready, and remove ONLY what the seeder created.
 *
 * Ownership: a record is demo data only when BOTH server-controlled markers hold: `isSynthetic`
 * (no API lets a client set it) and an id the seeder derives from the reference and the current
 * reset generation. Names and titles are never used to decide. The SQL delete repeats the
 * `is_synthetic = 1` condition, so even a wrong id cannot remove a genuine record.
 */

/** Reserved (never user-editable) settings keys. */
export const DEMO_GENERATION_KEY = '_demo_generation';
export const DEMO_LOCK_KEY = '_demo_lock';
export const DEMO_LAST_OPERATION_KEY = '_demo_last_operation';
/** '1' when the seeder (not an administrator) set the vendor name, so reset may clear it. */
export const DEMO_VENDOR_SET_KEY = '_demo_vendor_set';

const ADMIN_ONLY = 'Only Jira administrators can load or reset demo data.';
const BUSY = 'A demo load or reset is already running. Try again in a moment.';
const LEASE_MS = 5 * 60_000;
const DEMO_ISSUE_KEYS = ['PLAT-12', 'PLAT-20', 'PLAT-31'] as const;

export type JiraReadiness = 'CONFIGURED' | 'MISSING' | 'UNAVAILABLE';

export interface DemoFailure {
  readonly reference: string | null;
  readonly step: string;
  readonly message: string;
}

export interface DemoReadiness {
  readonly jira: JiraReadiness;
  /** Demo epics the administrator cannot see in Jira (missing, or no permission). */
  readonly missingIssues: readonly string[];
  /** Demo issues whose derived Jira property still waits for the repair sweep. */
  readonly propertySyncPending: readonly string[];
}

export interface DemoLoadResult {
  /** LOADED / ALREADY_LOADED only when every check passed; otherwise INCOMPLETE. */
  readonly outcome: 'LOADED' | 'ALREADY_LOADED' | 'INCOMPLETE';
  readonly created: readonly string[];
  readonly alreadyPresent: readonly string[];
  /** Rows that existed but needed repair (a missing link) in this run. */
  readonly updated: readonly string[];
  readonly failed: readonly DemoFailure[];
  readonly readiness: DemoReadiness;
  readonly demoClockDate: string | null;
  /** Plain-language readiness lines, in display order. */
  readonly messages: readonly string[];
}

export interface DemoResetResult {
  readonly outcome: 'RESET' | 'NOTHING_TO_RESET' | 'PARTIAL';
  readonly removed: readonly string[];
  readonly failed: readonly DemoFailure[];
  /** Shared demo issues whose derived property could not be recomputed yet (repair sweep). */
  readonly propertySyncPending: readonly string[];
  readonly settingsRestored: boolean;
  readonly messages: readonly string[];
}

export interface DemoLastOperation {
  readonly kind: 'LOAD' | 'RESET';
  readonly at: string;
  readonly outcome: string;
  readonly summary: string;
}

export interface DemoStatus {
  readonly state: 'NOT_LOADED' | 'LOADED' | 'PARTIAL' | 'BLOCKED';
  readonly present: readonly string[];
  readonly missing: readonly string[];
  /** References already used by records the seeder did not create: loading is refused. */
  readonly blockedBy: readonly string[];
  readonly demoClock: {
    readonly active: boolean;
    readonly date: string | null;
    /** The date as shown, e.g. "Dec 16, 2026". */
    readonly dateLabel: string | null;
    readonly label: string;
  };
  readonly readiness: DemoReadiness;
  /** When (real time, display zone) and how the last load or reset ended. */
  readonly lastOperation: (DemoLastOperation & { readonly atLabel: string }) | null;
}

/** Server-side seeding options. Not reachable from the API: owners default to the caller. */
export interface DemoLoadOptions {
  readonly ownerAccountId?: string;
  readonly owners?: Readonly<Record<string, string>>;
}

// ---------------------------------------------------------------------------------------------
// Lease lock: load and reset never interleave (Forge SQL has no transactions).
// ---------------------------------------------------------------------------------------------

async function acquireLock(deps: Deps, actor: string): Promise<string | null> {
  const now = deps.clock.now();
  const current = await deps.settings.get(DEMO_LOCK_KEY);
  if (current !== null && current !== '') {
    const expires = current.split('|')[1] ?? '';
    if (Date.parse(expires) > Date.parse(now)) return null;
  }
  const token = `${deps.ids()}|${new Date(Date.parse(now) + LEASE_MS).toISOString()}`;
  return (await deps.settings.compareAndSet(DEMO_LOCK_KEY, current, token, actor, now))
    ? token
    : null;
}

async function releaseLock(deps: Deps, token: string, actor: string): Promise<void> {
  try {
    await deps.settings.compareAndSet(DEMO_LOCK_KEY, token, '', actor, deps.clock.now());
  } catch {
    deps.logger.warn('demo.lock_release_failed', {});
  }
}

async function withLock<T>(
  deps: Deps,
  caller: Caller,
  work: () => Promise<Result<T>>,
): Promise<Result<T>> {
  const token = await acquireLock(deps, caller.accountId);
  if (token === null) return err(conflict(BUSY));
  try {
    return await work();
  } finally {
    await releaseLock(deps, token, caller.accountId);
  }
}

// ---------------------------------------------------------------------------------------------
// Shared reads
// ---------------------------------------------------------------------------------------------

function parseGeneration(raw: string | null): number {
  if (raw === null || raw === '') return 0;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new PersistenceError('CORRUPT_ROW', 'The demo generation counter is unreadable.');
  }
  return n;
}

interface Inventory {
  readonly generation: number;
  /** The stored counter as read, for the compare-and-set that advances it. */
  readonly generationRaw: string | null;
  /** Current-generation seeded rows, by reference. */
  readonly ours: ReadonlyMap<string, Commitment>;
  /** References held by any record the seeder did not create in this generation. */
  readonly blockedBy: readonly string[];
}

async function inventory(deps: Deps): Promise<Inventory> {
  const generationRaw = await deps.settings.get(DEMO_GENERATION_KEY);
  const generation = parseGeneration(generationRaw);
  const ours = new Map<string, Commitment>();
  const blockedBy: string[] = [];
  for (const row of DEMO_ROWS) {
    const id = demoCommitmentId(row.ref, generation);
    for (const c of await deps.commitments.listByReference(row.ref)) {
      if (c.id === id && c.isSynthetic) ours.set(row.ref, c);
      else if (!blockedBy.includes(row.ref)) blockedBy.push(row.ref);
    }
  }
  return { generation, generationRaw, ours, blockedBy };
}

/** Resolves the demo epics AS THE CALLER (read-only): Jira permissions decide what is visible. */
async function jiraReadiness(
  deps: Deps,
  caller: Caller,
): Promise<{ jira: JiraReadiness; missing: string[]; ids: Map<string, string> }> {
  const missing: string[] = [];
  const ids = new Map<string, string>();
  let unavailable = false;
  for (const key of DEMO_ISSUE_KEYS) {
    let r;
    try {
      r = await deps.issues.resolve(caller.accountId, key);
    } catch {
      r = { ok: false as const, reason: 'FETCH_FAILED' as const };
    }
    if (r.ok) ids.set(key, r.issueId);
    else if (r.reason === 'FETCH_FAILED') unavailable = true;
    else missing.push(key);
  }
  const jira: JiraReadiness = unavailable
    ? 'UNAVAILABLE'
    : missing.length > 0
      ? 'MISSING'
      : 'CONFIGURED';
  return { jira, missing, ids };
}

async function pendingProperties(deps: Deps, ids: ReadonlyMap<string, string>): Promise<string[]> {
  const dirty = new Set((await deps.propertySync.listDirty(200)).map((d) => d.issueId));
  return [...ids].filter(([, id]) => dirty.has(id)).map(([key]) => key);
}

async function readLastOperation(deps: Deps): Promise<DemoLastOperation | null> {
  const raw = await deps.settings.get(DEMO_LAST_OPERATION_KEY);
  if (raw === null || raw === '') return null;
  try {
    const v = JSON.parse(raw) as Partial<DemoLastOperation>;
    return (v.kind === 'LOAD' || v.kind === 'RESET') &&
      typeof v.at === 'string' &&
      typeof v.outcome === 'string' &&
      typeof v.summary === 'string'
      ? { kind: v.kind, at: v.at, outcome: v.outcome, summary: v.summary }
      : null;
  } catch {
    return null;
  }
}

async function recordLastOperation(
  deps: Deps,
  caller: Caller,
  op: Omit<DemoLastOperation, 'at'>,
): Promise<void> {
  const at = deps.clock.now();
  try {
    await deps.settings.set(
      DEMO_LAST_OPERATION_KEY,
      JSON.stringify({ ...op, at }),
      caller.accountId,
      at,
    );
  } catch {
    deps.logger.warn('demo.last_operation_unsaved', {});
  }
}

// ---------------------------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------------------------

export async function getDemoStatus(deps: Deps, caller: Caller): Promise<Result<DemoStatus>> {
  const allowed = await requireAdmin(deps, caller, ADMIN_ONLY);
  if (!allowed.ok) return allowed;
  const [inv, demo, jira, lastOperation, display] = await Promise.all([
    inventory(deps),
    readDemoClock(deps),
    jiraReadiness(deps, caller),
    readLastOperation(deps),
    getDisplaySettings(deps),
  ]);
  const present = DEMO_ROWS.map((r) => r.ref).filter((ref) => inv.ours.has(ref));
  const missing = DEMO_ROWS.map((r) => r.ref).filter((ref) => !inv.ours.has(ref));
  const foreign = inv.blockedBy.filter((ref) => !inv.ours.has(ref));
  const state =
    foreign.length > 0
      ? 'BLOCKED'
      : present.length === 0
        ? 'NOT_LOADED'
        : missing.length === 0
          ? 'LOADED'
          : 'PARTIAL';
  return ok({
    state,
    present,
    missing,
    blockedBy: inv.blockedBy,
    demoClock: {
      active: demo !== null,
      date: demo,
      dateLabel: demo === null ? null : formatDate(demo),
      label: DEMO_CLOCK_LABEL,
    },
    readiness: {
      jira: jira.jira,
      missingIssues: jira.missing,
      propertySyncPending: await pendingProperties(deps, jira.ids),
    },
    lastOperation:
      lastOperation === null
        ? null
        : { ...lastOperation, atLabel: instantLabel(lastOperation.at, display.timeZone) },
  });
}

function instantLabel(at: string, timeZone: string): string {
  const instant = parseInstant(at);
  return instant.ok ? formatDate(dayOf(instant.value, timeZone)) : 'Unknown date';
}

// ---------------------------------------------------------------------------------------------
// Load
// ---------------------------------------------------------------------------------------------

/**
 * Loads (or repairs) the five synthetic commitments. Idempotent: rows are found by their seed ids,
 * links by (commitment, issue), evaluations and audit by deterministic ids, so loading three times
 * leaves exactly five rows and no duplicate links, properties or events. Refuses when any of the
 * references C-101..C-105 is held by a record the seeder did not create (a real ledger).
 */
export async function loadDemoData(
  deps: Deps,
  caller: Caller,
  options: DemoLoadOptions = {},
): Promise<Result<DemoLoadResult>> {
  const allowed = await requireAdmin(deps, caller, ADMIN_ONLY);
  if (!allowed.ok) return allowed;
  return withLock(deps, caller, () => load(deps, caller, options));
}

async function load(
  deps: Deps,
  caller: Caller,
  options: DemoLoadOptions,
): Promise<Result<DemoLoadResult>> {
  const before = await inventory(deps);
  if (before.blockedBy.length > 0) {
    return err(
      conflict(
        `References ${before.blockedBy.join(', ')} already belong to records the demo seeder did not create. ` +
          'Kept will not load the demo scenario next to them; use a separate development site.',
      ),
    );
  }
  const failed: DemoFailure[] = [];

  // 1. Settings the scenario needs, only where the administrator has not chosen otherwise.
  //    Audited like any settings change (SETTINGS_CHANGED through the outbox).
  const [demo, vendor] = await Promise.all([
    readDemoClock(deps),
    deps.settings.get(VENDOR_NAME_KEY),
  ]);
  const patch: { demoClockDate?: string; vendorName?: string } = {};
  if (demo === null) patch.demoClockDate = DEMO_REFERENCE_DATE;
  if (vendor === null || vendor.trim() === '') {
    patch.vendorName = DEMO_VENDOR_NAME;
    // Marked first: reset clears the vendor only if this flag is set AND the value is unchanged.
    await deps.settings.set(DEMO_VENDOR_SET_KEY, '1', caller.accountId, deps.clock.now());
  }
  if (Object.keys(patch).length > 0) {
    const saved = await updateSettings(deps, caller, patch);
    if (!saved.ok) failed.push({ reference: null, step: 'settings', message: saved.error.message });
  }

  // 2. The rows.
  const seeded = await seedDemoScenario(
    deps,
    caller,
    options.ownerAccountId ?? caller.accountId,
    options.owners ?? {},
    before.generation,
  );
  if (!seeded.ok) return seeded;

  // 3. Links, resolved as the administrator. Missing epics are reported, never invented.
  const jira = await jiraReadiness(deps, caller);
  const updated: string[] = [];
  for (const row of DEMO_ROWS) {
    if (row.issueKey === null || !jira.ids.has(row.issueKey)) continue;
    const id = demoCommitmentId(row.ref, before.generation);
    // Checked before linking: a link finished by settling an interrupted change is a repair too.
    const wasLinked = (await deps.links.listActive(id)).some((l) => l.issueKey === row.issueKey);
    let linked;
    try {
      linked = await addLink(deps, caller, id, row.issueKey, 'PRIMARY');
    } catch {
      deps.logger.error('demo.link_failed', {});
      failed.push({ reference: row.ref, step: 'link', message: 'The link could not be saved.' });
      continue;
    }
    if (!linked.ok) {
      failed.push({ reference: row.ref, step: 'link', message: linked.error.message });
    } else if (!wasLinked && seeded.value.alreadyPresent.includes(row.ref)) {
      updated.push(row.ref);
    }
  }

  // 4. Evaluate every open demo row with the engine (deterministic ids: replays add nothing).
  for (const row of DEMO_ROWS) {
    const id = demoCommitmentId(row.ref, before.generation);
    const c = await deps.commitments.getById(id);
    if (c === null || !isOpenLifecycleState(c.lifecycleState)) continue;
    try {
      const r = await recomputeCommitment(deps, {
        commitmentId: id,
        trigger: 'demo_load',
        correlationId: deterministicUuid(`kept-demo-load:${id}`),
      });
      if (!r.ok) failed.push({ reference: row.ref, step: 'evaluate', message: r.error.message });
    } catch {
      deps.logger.error('demo.evaluate_failed', {});
      failed.push({ reference: row.ref, step: 'evaluate', message: 'Evaluation did not finish.' });
    }
  }

  const readiness: DemoReadiness = {
    jira: jira.jira,
    missingIssues: jira.missing,
    propertySyncPending: await pendingProperties(deps, jira.ids),
  };
  const created = seeded.value.created;
  const complete =
    failed.length === 0 &&
    readiness.jira === 'CONFIGURED' &&
    readiness.propertySyncPending.length === 0;
  const outcome: DemoLoadResult['outcome'] = !complete
    ? 'INCOMPLETE'
    : created.length === 0 && updated.length === 0
      ? 'ALREADY_LOADED'
      : 'LOADED';
  const messages = loadMessages(outcome, created, readiness, failed);
  const result: DemoLoadResult = {
    outcome,
    created,
    alreadyPresent: seeded.value.alreadyPresent,
    updated,
    failed,
    readiness,
    demoClockDate: await readDemoClock(deps),
    messages,
  };
  await recordLastOperation(deps, caller, {
    kind: 'LOAD',
    outcome,
    summary: `${String(created.length)} created, ${String(seeded.value.alreadyPresent.length)} already present, ${String(updated.length)} repaired, ${String(failed.length)} failed`,
  });
  return ok(result);
}

function loadMessages(
  outcome: DemoLoadResult['outcome'],
  created: readonly string[],
  readiness: DemoReadiness,
  failed: readonly DemoFailure[],
): string[] {
  const lines: string[] = [];
  lines.push(
    outcome === 'ALREADY_LOADED'
      ? 'Demo data already loaded'
      : created.length > 0
        ? 'Demo data loaded'
        : 'Demo data present',
  );
  if (readiness.jira === 'CONFIGURED') lines.push('Jira artifacts configured');
  else if (readiness.jira === 'MISSING') {
    lines.push(`Jira artifacts missing: ${readiness.missingIssues.join(', ')}`);
  } else lines.push('Jira artifacts not checked: Jira did not respond');
  if (readiness.propertySyncPending.length > 0) {
    lines.push(`Property synchronization pending: ${readiness.propertySyncPending.join(', ')}`);
  }
  if (failed.length > 0) lines.push(`${String(failed.length)} step(s) failed`);
  if (outcome === 'INCOMPLETE') lines.push('Demo setup incomplete');
  return lines;
}

// ---------------------------------------------------------------------------------------------
// Reset
// ---------------------------------------------------------------------------------------------

/**
 * Removes ONLY the current generation's seeded rows (both ownership markers must hold) and their
 * links. Shared issues keep their links to genuine commitments; their derived property is
 * recomputed from what remains. Genuine commitments, Jira projects/issues/versions, audit history
 * and unrelated settings are never touched. Each removal is audited (write-ahead, deterministic
 * id). A partial failure is reported and safe to retry; only a complete reset moves to the next
 * generation, so a reload never reuses an id that still has history.
 */
export async function resetDemoData(
  deps: Deps,
  caller: Caller,
  input: unknown,
): Promise<Result<DemoResetResult>> {
  const allowed = await requireAdmin(deps, caller, ADMIN_ONLY);
  if (!allowed.ok) return allowed;
  if (
    typeof input !== 'object' ||
    input === null ||
    (input as { confirm?: unknown }).confirm !== true
  ) {
    return err(validationError('confirm', 'Confirm the reset to continue.'));
  }
  return withLock(deps, caller, () => reset(deps, caller));
}

async function reset(deps: Deps, caller: Caller): Promise<Result<DemoResetResult>> {
  const inv = await inventory(deps);
  const removed: string[] = [];
  const failed: DemoFailure[] = [];
  const touchedIssues = new Map<string, string>();

  for (const row of DEMO_ROWS) {
    const c = inv.ours.get(row.ref);
    if (c === undefined) continue;
    try {
      if (!(await settlePendingFor(deps, c.id))) {
        failed.push({
          reference: row.ref,
          step: 'settle',
          message: 'A change is still being finalised.',
        });
        continue;
      }
      const links = await deps.links.listActive(c.id);
      await appendAudit(deps, {
        id: deterministicUuid(`kept-demo-reset:${c.id}`),
        commitmentId: c.id,
        type: 'DEMO_RECORD_REMOVED',
        actor: caller.accountId,
        before: { ref: row.ref, synthetic: true, links: links.map((l) => l.issueKey) },
        after: null,
        correlationId: deterministicUuid(`kept-demo-reset:g${String(inv.generation)}`),
      });
      for (const link of links) {
        await deps.links.remove(c.id, link.issueId, caller.accountId, deps.clock.now());
        touchedIssues.set(link.issueId, link.issueKey);
      }
      await deps.commitments.deleteSynthetic(c.id);
      if ((await deps.commitments.getById(c.id)) === null) removed.push(row.ref);
      else
        failed.push({ reference: row.ref, step: 'delete', message: 'The record was not removed.' });
    } catch {
      deps.logger.error('demo.reset_failed', {});
      failed.push({ reference: row.ref, step: 'delete', message: 'The record was not removed.' });
    }
  }

  // Shared issues: recompute the derived property from the genuine commitments that remain.
  const propertySyncPending: string[] = [];
  for (const [issueId, key] of touchedIssues) {
    if (!(await syncIssueProperty(deps, issueId))) propertySyncPending.push(key);
  }

  // Every complete reset advances the generation, also a retry that found nothing left (its
  // earlier attempt may have removed the rows and then failed here).
  let settingsRestored = true;
  if (failed.length === 0) {
    const advanced = await deps.settings.compareAndSet(
      DEMO_GENERATION_KEY,
      inv.generationRaw,
      String(inv.generation + 1),
      caller.accountId,
      deps.clock.now(),
    );
    if (!advanced) {
      failed.push({ reference: null, step: 'generation', message: 'Could not finish the reset.' });
    }
    settingsRestored = await restoreSettings(deps, caller);
  }

  const outcome: DemoResetResult['outcome'] =
    failed.length > 0 || !settingsRestored
      ? 'PARTIAL'
      : removed.length === 0
        ? 'NOTHING_TO_RESET'
        : 'RESET';
  const messages: string[] = [
    outcome === 'NOTHING_TO_RESET'
      ? 'No demo data to remove'
      : `${String(removed.length)} synthetic commitment(s) removed`,
  ];
  if (failed.length > 0)
    messages.push(`${String(failed.length)} step(s) failed; run the reset again`);
  if (propertySyncPending.length > 0) {
    messages.push(`Property synchronization pending: ${propertySyncPending.join(', ')}`);
  }
  if (!settingsRestored) messages.push('Demo settings were not restored; run the reset again');
  await recordLastOperation(deps, caller, {
    kind: 'RESET',
    outcome,
    summary: `${String(removed.length)} removed, ${String(failed.length)} failed`,
  });
  return ok({ outcome, removed, failed, propertySyncPending, settingsRestored, messages });
}

/** Turns the demo clock off and clears the vendor name only if the seeder set it and it is unchanged. */
async function restoreSettings(deps: Deps, caller: Caller): Promise<boolean> {
  const [demo, vendor, vendorSet] = await Promise.all([
    readDemoClock(deps),
    deps.settings.get(VENDOR_NAME_KEY),
    deps.settings.get(DEMO_VENDOR_SET_KEY),
  ]);
  const patch: { demoClockDate?: string; vendorName?: string } = {};
  if (demo !== null) patch.demoClockDate = '';
  const clearVendor = vendorSet === '1' && vendor === DEMO_VENDOR_NAME;
  if (clearVendor) patch.vendorName = '';
  if (Object.keys(patch).length > 0) {
    const saved = await updateSettings(deps, caller, patch);
    if (!saved.ok) return false;
  }
  if (vendorSet === '1') {
    await deps.settings.set(DEMO_VENDOR_SET_KEY, '', caller.accountId, deps.clock.now());
  }
  return true;
}
