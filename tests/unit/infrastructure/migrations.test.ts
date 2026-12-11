import { describe, expect, it } from 'vitest';

import { MIGRATIONS } from '../../../src/infrastructure/forge-sql/migrations';
import { runMigrations } from '../../../src/infrastructure/forge-sql/migrations';
import type { MigrationRunnerLike } from '../../../src/infrastructure/forge-sql/migrations';

const EXPECTED_TABLES = [
  'commitment',
  'commitment_link',
  'evaluation',
  'acceptance',
  'audit_event',
  'notification_dedupe',
  'settings',
];

describe('migration definitions (static DDL contract)', () => {
  it('create exactly the seven product tables, in order', () => {
    const tables = MIGRATIONS.filter((m) => m.statement.startsWith('CREATE')).map(
      (m) => /^CREATE TABLE IF NOT EXISTS (\w+) \(/.exec(m.statement)?.[1],
    );
    expect(tables).toEqual(EXPECTED_TABLES);
  });

  it('only extend tables with additive, idempotent ADD COLUMN IF NOT EXISTS (never destructive)', () => {
    const others = MIGRATIONS.filter((m) => !m.statement.startsWith('CREATE'));
    expect(others.map((m) => m.name)).toEqual(['v008_add_commitment_pending_audit']);
    for (const m of others) {
      expect(m.statement).toMatch(
        /^ALTER TABLE \w+ ADD COLUMN IF NOT EXISTS \w+ [A-Z0-9()]+ NULL$/,
      );
    }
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
    for (const m of MIGRATIONS.filter((x) => x.statement.startsWith('CREATE'))) {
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
