import { sql } from '@forge/sql';

import { classifySqlError } from './sql-errors';

/** Only scalar values are ever bound; SQL text is built from constants and validated integers. */
export type SqlValue = string | number | null;

export type SqlRow = Readonly<Record<string, unknown>>;

/**
 * The one seam between the repositories and the database. Every statement is a single,
 * parameterised statement (Forge SQL allows exactly one per call and has no transactions).
 */
export interface SqlExecutor {
  query(statement: string, params: readonly SqlValue[]): Promise<readonly SqlRow[]>;
  /** Runs INSERT/UPDATE/DELETE and returns the affected row count. */
  execute(
    statement: string,
    params: readonly SqlValue[],
  ): Promise<{ readonly affectedRows: number }>;
}

interface UpdateResult {
  readonly affectedRows?: unknown;
}

export function createForgeSqlExecutor(): SqlExecutor {
  return {
    async query(statement, params) {
      try {
        const result = await sql
          .prepare<Record<string, unknown>>(statement)
          .bindParams(...params)
          .execute();
        return Array.isArray(result.rows) ? result.rows : [];
      } catch (error) {
        throw classifySqlError(error);
      }
    },
    async execute(statement, params) {
      try {
        const result = await sql
          .prepare<UpdateResult>(statement)
          .bindParams(...params)
          .execute();
        const rows = result.rows as unknown as UpdateResult | undefined;
        const affected = rows?.affectedRows;
        return { affectedRows: typeof affected === 'number' ? affected : Number(affected ?? 0) };
      } catch (error) {
        throw classifySqlError(error);
      }
    },
  };
}
