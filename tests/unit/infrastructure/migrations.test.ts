import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { MIGRATIONS } from '../../../src/infrastructure/forge-sql/migrations';
import { runMigrations } from '../../../src/infrastructure/forge-sql/migrations';
import type { MigrationRunnerLike } from '../../../src/infrastructure/forge-sql/migrations';

/** Tables in creation order: the seven product tables, then the Stage 4 additions (ADR 0009). */
const EXPECTED_TABLES = [
  'commitment',
  'commitment_link',
  'evaluation',
  'acceptance',
  'audit_event',
  'notification_dedupe',
  'settings',
  'event_inbox',
  'issue_property_sync',
  'account_reference',
];

/** SHA-256 of every migration shipped before Stage 4. A shipped migration is never edited. */
const SHIPPED: readonly (readonly [string, string])[] = [
  ['v001_create_commitment', '8410d3c4c327c4337828f3a824708f88896bc16190023972d5b4584f25ab5929'],
  [
    'v002_create_commitment_link',
    '8f0550dd04724d3d68c31ec6a13d9d588cd4adbfe7abe85e46bf7efe87af8c60',
  ],
  ['v003_create_evaluation', '6067488f0d134d6d586208bf313362d0384ee2cea84e80d9dadc0f67986a7259'],
  ['v004_create_acceptance', '06f6c2dc64305b8837978f599b7b63f739f595b6876cb997218b8a667307c262'],
  ['v005_create_audit_event', 'abd74b7ce766f6b3cf890ce2d65fb0ee73318f56b21c985646b52e4c6f52f84d'],
  [
    'v006_create_notification_dedupe',
    '0d36c978a7b415401a72eb8735df1706ee7389c0bc01bef4cdf8ff1d08eef968',
  ],
  ['v007_create_settings', '984441fbbd9afbfe7c33414f697e8b7c5aa8611b25e1c14e87b51db187cd574f'],
  [
    'v008_add_commitment_pending_audit',
    '5c730c8eb4430ba73e7e7c964943f21d271dba61f332dd3222195a681aada6f3',
  ],
];

describe('migration definitions (static DDL contract)', () => {
  it('create exactly the product tables, in order', () => {
    const tables = MIGRATIONS.filter((m) => m.statement.startsWith('CREATE TABLE')).map(
      (m) => /^CREATE TABLE IF NOT EXISTS (\w+) \(/.exec(m.statement)?.[1],
    );
    expect(tables).toEqual(EXPECTED_TABLES);
  });

  it('only extend tables with additive, idempotent ADD COLUMN IF NOT EXISTS (never destructive)', () => {
    const others = MIGRATIONS.filter((m) => !m.statement.startsWith('CREATE TABLE'));
    expect(others.map((m) => m.name)).toEqual([
      'v008_add_commitment_pending_audit',
      'v009_add_notification_payload',
      'v012_add_commitment_arr_recorded',
      'v013_add_commitment_reference',
      'v014_add_acceptance_claim_token',
      'v015_add_acceptance_claim_expires',
      'v016_add_acceptance_attempt_count',
      'v017_add_acceptance_request_marker',
      'v018_unique_acceptance_request_marker',
    ]);
    // The guard allows exactly three shapes: a nullable added column, the one defaulted counter that
    // ADR 0023 approved (D9), and the one unique index ADR 0023 approved (v018). Nothing else.
    const NULLABLE = /^ALTER TABLE \w+ ADD COLUMN IF NOT EXISTS \w+ [A-Z0-9()]+ NULL$/;
    const COUNTER =
      /^ALTER TABLE acceptance ADD COLUMN IF NOT EXISTS attempt_count INT NOT NULL DEFAULT 0$/;
    const MARKER_INDEX =
      /^CREATE UNIQUE INDEX IF NOT EXISTS uq_acceptance_marker ON acceptance \(request_marker\)$/;
    for (const m of others) {
      const allowed =
        NULLABLE.test(m.statement) || COUNTER.test(m.statement) || MARKER_INDEX.test(m.statement);
      expect(allowed, m.name).toBe(true);
    }
  });

  it('adds exactly the approved J3 schema, in order, with the exact statements (ADR 0023)', () => {
    const start = MIGRATIONS.findIndex((m) => m.name.startsWith('v014_'));
    const j3 = MIGRATIONS.slice(start, start + 5);
    expect(j3).toEqual([
      {
        name: 'v014_add_acceptance_claim_token',
        statement: 'ALTER TABLE acceptance ADD COLUMN IF NOT EXISTS claim_token CHAR(36) NULL',
      },
      {
        name: 'v015_add_acceptance_claim_expires',
        statement:
          'ALTER TABLE acceptance ADD COLUMN IF NOT EXISTS claim_expires_at DATETIME(3) NULL',
      },
      {
        name: 'v016_add_acceptance_attempt_count',
        statement:
          'ALTER TABLE acceptance ADD COLUMN IF NOT EXISTS attempt_count INT NOT NULL DEFAULT 0',
      },
      {
        name: 'v017_add_acceptance_request_marker',
        statement: 'ALTER TABLE acceptance ADD COLUMN IF NOT EXISTS request_marker CHAR(12) NULL',
      },
      {
        name: 'v018_unique_acceptance_request_marker',
        statement:
          'CREATE UNIQUE INDEX IF NOT EXISTS uq_acceptance_marker ON acceptance (request_marker)',
      },
    ]);
  });

  it('adds exactly the personal-data registry after J3, as the last migration (ADR 0024)', () => {
    const start = MIGRATIONS.findIndex((m) => m.name.startsWith('v019_'));
    expect(MIGRATIONS.slice(start)).toEqual([
      {
        name: 'v019_create_account_reference',
        statement: `CREATE TABLE IF NOT EXISTS account_reference (
  account_id VARCHAR(128) NOT NULL,
  stored_since DATETIME(3) NOT NULL,
  last_reported_at DATETIME(3) NULL,
  PRIMARY KEY (account_id),
  INDEX idx_account_reference_reported (last_reported_at)
)`,
      },
    ]);
  });

  it('never edits a shipped migration (v001-v008 are byte-identical to what was committed)', () => {
    for (const [name, hash] of SHIPPED) {
      const m = MIGRATIONS.find((x) => x.name === name);
      expect(m, name).toBeDefined();
      expect(
        createHash('sha256')
          .update(m?.statement ?? '')
          .digest('hex'),
        name,
      ).toBe(hash);
    }
    // the new migrations are strictly appended after them
    expect(MIGRATIONS.slice(0, SHIPPED.length).map((m) => m.name)).toEqual(SHIPPED.map(([n]) => n));
  });

  it('use unique, ordered, versioned names', () => {
    const names = MIGRATIONS.map((m) => m.name);
    expect(new Set(names).size).toBe(names.length);
    names.forEach((n, i) => {
      expect(n.startsWith(`v${String(i + 1).padStart(3, '0')}_`)).toBe(true);
    });
  });

  it('is one statement per migration (Forge executeDDL runs a single statement)', () => {
    for (const m of MIGRATIONS) expect(m.statement.trim().endsWith(';')).toBe(false);
    for (const m of MIGRATIONS) expect(m.statement.includes(';')).toBe(false);
  });

  it('avoids constructs the platform does not support or that make retries unsafe', () => {
    for (const m of MIGRATIONS) {
      expect(m.statement).not.toMatch(/AUTO_INCREMENT/i);
      expect(m.statement).not.toMatch(/FOREIGN KEY|REFERENCES/i);
      expect(m.statement).not.toMatch(/\bDROP\b|\bTRUNCATE\b|\bRENAME\b|\bMODIFY\b|\bCHANGE\b/i);
    }
  });

  it('declares a primary key on every table', () => {
    for (const m of MIGRATIONS.filter((x) => x.statement.startsWith('CREATE TABLE'))) {
      expect(m.statement).toMatch(/PRIMARY KEY/);
    }
  });

  it('enforces the one-acceptance-per-delivery-cycle and unique-request invariants in the schema', () => {
    const acceptance = MIGRATIONS.find((m) => m.name.includes('acceptance'))?.statement ?? '';
    expect(acceptance).toMatch(
      /UNIQUE INDEX uq_acceptance_cycle \(commitment_id, delivery_cycle\)/,
    );
    expect(acceptance).toMatch(/UNIQUE INDEX uq_acceptance_request \(jsm_request_key\)/);
  });

  it('stores ARR as BIGINT minor units and dates as DATE (no float money, no string dates)', () => {
    const commitment = MIGRATIONS[0]?.statement ?? '';
    expect(commitment).toMatch(/arr_cents BIGINT NOT NULL/);
    expect(commitment).toMatch(/due_date DATE NOT NULL/);
    expect(commitment).not.toMatch(/FLOAT|DOUBLE|DECIMAL/i);
  });

  it('keys notification de-duplication on (commitment, from, to, date)', () => {
    const s = MIGRATIONS.find((m) => m.name.includes('notification'))?.statement ?? '';
    expect(s).toMatch(/PRIMARY KEY \(commitment_id, from_status, to_status, on_date\)/);
  });
});

/** Mirrors @forge/sql's MigrationRunner semantics: enqueue de-duplicates by name; run applies new ones. */
class FakeRunner implements MigrationRunnerLike {
  readonly queued = new Map<string, string>();
  readonly applied: string[] = [];
  runCalls = 0;
  constructor(private readonly failures: Error[] = []) {}

  enqueue(name: string, statement: string): MigrationRunnerLike {
    if (!this.queued.has(name)) this.queued.set(name, statement);
    return this;
  }

  run(): Promise<string[]> {
    this.runCalls += 1;
    const failure = this.failures.shift();
    if (failure) return Promise.reject(failure);
    const fresh = [...this.queued.keys()].filter((n) => !this.applied.includes(n));
    this.applied.push(...fresh);
    return Promise.resolve(fresh);
  }
}

describe('runMigrations', () => {
  const fast = { sleep: () => Promise.resolve() };

  it('a failing v018 leaves v014 to v017 applied, keeps failing loudly, and a later run applies v018 and what follows it (fail-closed dispatch)', async () => {
    /** Applies migrations in order and stops at the first one that throws, like the platform runner. */
    class OrderedRunner implements MigrationRunnerLike {
      readonly queued = new Map<string, string>();
      readonly applied: string[] = [];
      broken: string | null = 'v018_unique_acceptance_request_marker';
      enqueue(name: string, statement: string): MigrationRunnerLike {
        if (!this.queued.has(name)) this.queued.set(name, statement);
        return this;
      }
      run(): Promise<string[]> {
        const fresh: string[] = [];
        for (const name of this.queued.keys()) {
          if (this.applied.includes(name)) continue;
          if (name === this.broken) return Promise.reject(new Error('index unsupported'));
          this.applied.push(name);
          fresh.push(name);
        }
        return Promise.resolve(fresh);
      }
    }
    const runner = new OrderedRunner();
    let clock = 0;
    await expect(
      runMigrations(runner, {
        deadlineMs: 6_000,
        backoffMs: 2_000,
        now: () => clock,
        sleep: (ms) => {
          clock += ms;
          return Promise.resolve();
        },
      }),
    ).rejects.toThrow('index unsupported');
    expect(runner.applied.slice(-4)).toEqual([
      'v014_add_acceptance_claim_token',
      'v015_add_acceptance_claim_expires',
      'v016_add_acceptance_attempt_count',
      'v017_add_acceptance_request_marker',
    ]);
    expect(runner.applied).not.toContain('v018_unique_acceptance_request_marker');
    runner.broken = null;
    expect(await runMigrations(runner, fast)).toEqual([
      'v018_unique_acceptance_request_marker',
      'v019_create_account_reference',
    ]);
    expect(await runMigrations(runner, fast)).toEqual([]);
  });

  it('enqueues every migration and applies them all on first run', async () => {
    const runner = new FakeRunner();
    const applied = await runMigrations(runner, fast);
    expect(applied).toEqual(MIGRATIONS.map((m) => m.name));
    expect(runner.queued.size).toBe(MIGRATIONS.length);
  });

  it('is idempotent: a second run (same singleton) applies nothing and does not duplicate the queue', async () => {
    const runner = new FakeRunner();
    await runMigrations(runner, fast);
    const second = await runMigrations(runner, fast);
    expect(second).toEqual([]);
    expect(runner.queued.size).toBe(MIGRATIONS.length);
  });

  it('retries transient failures and then succeeds', async () => {
    const runner = new FakeRunner([new Error('timeout'), new Error('timeout')]);
    const applied = await runMigrations(runner, fast);
    expect(runner.runCalls).toBe(3);
    expect(applied).toHaveLength(MIGRATIONS.length);
  });

  it('throws the last error once the deadline is exhausted so the async event is redelivered', async () => {
    let clock = 0;
    const runner = new FakeRunner(Array.from({ length: 100 }, () => new Error('db down')));
    await expect(
      runMigrations(runner, {
        deadlineMs: 10_000,
        backoffMs: 2_000,
        now: () => clock,
        sleep: (ms) => {
          clock += ms;
          return Promise.resolve();
        },
      }),
    ).rejects.toThrow('db down');
    // Bounded: never loops forever.
    expect(runner.runCalls).toBeLessThanOrEqual(6);
    expect(runner.runCalls).toBeGreaterThan(1);
  });
});
