/**
 * Executes the adapters' real SQL against an in-memory SQLite database built from the real
 * migration statements. SQLite is NOT TiDB: this proves statement shape, parameter binding, CAS,
 * uniqueness, ordering and pagination, not TiDB-specific behaviour. A small dialect shim bridges the
 * handful of MySQL-only constructs, and BIGINT columns are returned as strings to mimic Forge SQL.
 * Real Forge SQL execution remains BLOCKED (no site / Docker daemon) — see docs/TEST_PLAN.md.
 */
import { DatabaseSync } from 'node:sqlite';

import { MIGRATIONS } from '../../src/infrastructure/forge-sql/migrations/definitions';
import type { MigrationDefinition } from '../../src/infrastructure/forge-sql/migrations/definitions';
import type {
  SqlExecutor,
  SqlRow,
  SqlValue,
} from '../../src/infrastructure/forge-sql/sql-executor';
import { classifySqlError } from '../../src/infrastructure/forge-sql/sql-errors';

const BIGINT_COLUMNS = new Set(['arr_cents', 'total']);

/** The unique key each upserted table conflicts on (TiDB infers it from the primary key). */
const UPSERT_KEY: Readonly<Record<string, string>> = {
  settings: 'setting_key',
  issue_property_sync: 'issue_id',
};

export function toSqliteDialect(statement: string): string {
  const table = /^\s*INSERT (?:IGNORE )?INTO (\w+)/.exec(statement)?.[1] ?? '';
  return (
    statement
      .replace(/INSERT IGNORE INTO/g, 'INSERT OR IGNORE INTO')
      .replace(/LEFT\(([^,()]+),\s*(\d+)\)/g, 'substr($1, 1, $2)')
      // MySQL allows `DELETE ... LIMIT n`; SQLite builds usually do not. Test data is tiny, so the
      // limit is dropped (a dialect gap, not a behaviour the tests rely on).
      .replace(/^(\s*DELETE FROM[\s\S]*?)\s+LIMIT\s+\d+\s*$/, '$1')
      .replace(
        /ON DUPLICATE KEY UPDATE([\s\S]*)$/,
        (_m, assignments: string) =>
          `ON CONFLICT(${UPSERT_KEY[table] ?? 'setting_key'}) DO UPDATE SET${assignments.replace(/VALUES\((\w+)\)/g, 'excluded.$1')}`,
      )
  );
}

/** Turns a MySQL `CREATE TABLE` (inline INDEX clauses) into SQLite DDL plus separate indexes. */
export function migrationToSqlite(statement: string): string[] {
  if (statement.startsWith('ALTER TABLE'))
    return [statement.replace('ADD COLUMN IF NOT EXISTS', 'ADD COLUMN')];
  const indexes: string[] = [];
  const table = /CREATE TABLE IF NOT EXISTS (\w+)/.exec(statement)?.[1] ?? '';
  const body = statement
    .split('\n')
    .filter((line) => {
      const m = /^\s*(UNIQUE )?INDEX (\w+) \(([^)]*)\),?\s*$/.exec(line);
      if (m === null) return true;
      indexes.push(
        `CREATE ${m[1] ?? ''}INDEX IF NOT EXISTS ${m[2] ?? ''} ON ${table} (${m[3] ?? ''})`,
      );
      return false;
    })
    .join('\n')
    .replace(/,\s*\n\)/, '\n)');
  return [body, ...indexes];
}

export interface SqliteHarness {
  readonly executor: SqlExecutor;
  readonly statements: { sql: string; params: readonly SqlValue[] }[];
  raw(sql: string, params?: readonly SqlValue[]): SqlRow[];
  /** Applies one more migration (for upgrade tests that start from an older schema). */
  migrate(m: MigrationDefinition): void;
}

/** `migrations` defaults to all of them; pass a prefix to start from an older schema. */
export function createSqliteHarness(
  migrations: readonly MigrationDefinition[] = MIGRATIONS,
): SqliteHarness {
  const db = new DatabaseSync(':memory:');
  const migrate = (m: MigrationDefinition): void => {
    for (const ddl of migrationToSqlite(m.statement)) db.exec(ddl);
  };
  for (const m of migrations) migrate(m);
  const statements: { sql: string; params: readonly SqlValue[] }[] = [];

  const executor: SqlExecutor = {
    query(statement, params) {
      statements.push({ sql: statement, params });
      try {
        const rows = db.prepare(toSqliteDialect(statement)).all(...params) as SqlRow[];
        return Promise.resolve(
          rows.map((row) =>
            Object.fromEntries(
              Object.entries(row).map(([k, v]) => [
                k,
                BIGINT_COLUMNS.has(k) && typeof v === 'number' ? String(v) : v,
              ]),
            ),
          ),
        );
      } catch (error) {
        return Promise.reject(classifySqlError(error));
      }
    },
    execute(statement, params) {
      statements.push({ sql: statement, params });
      try {
        const result = db.prepare(toSqliteDialect(statement)).run(...params);
        return Promise.resolve({ affectedRows: Number(result.changes) });
      } catch (error) {
        return Promise.reject(classifySqlError(error));
      }
    },
  };
  return {
    executor,
    statements,
    raw: (statement, params = []) => db.prepare(statement).all(...params),
    migrate,
  };
}
