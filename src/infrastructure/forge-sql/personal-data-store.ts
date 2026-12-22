/**
 * Every place Kept stores an Atlassian account ID, as one adapter (ADR 0024). Adding a column or a
 * JSON payload that holds an account ID means adding it to SCAN_COLUMNS / JSON_SOURCES and ERASE.
 *
 * Checked to hold none: evaluation.inputs_snapshot (only `assigned: boolean`), event_inbox.payload
 * (issue, project and version IDs), the `kept-commitments` issue property (counts and dates).
 */
import type { AccountRegistry, PersonalDataStore } from '../../application/personal-data-report';
import {
  ERASED_ACCOUNT_ID,
  accountIdsInJson,
  isReportableAccountId,
} from '../../domain/privacy/personal-data';
import type { RegisteredAccount, StoredAccount } from '../../domain/privacy/personal-data';
import type { IsoInstant } from '../../domain/shared/dates';
import { RowReader, instantToSql } from './row-reader';
import type { SqlExecutor } from './sql-executor';

/** Plain columns holding one account ID, with the row time used as its age (the oldest available). */
const SCAN_COLUMNS: readonly { table: string; column: string; time: string; where?: string }[] = [
  { table: 'commitment', column: 'owner_account_id', time: 'created_at' },
  { table: 'commitment', column: 'created_by', time: 'created_at' },
  { table: 'commitment', column: 'updated_by', time: 'created_at' },
  { table: 'commitment_link', column: 'created_by', time: 'created_at' },
  { table: 'commitment_link', column: 'removed_by', time: 'created_at' },
  { table: 'acceptance', column: 'customer_account_id', time: 'created_at' },
  { table: 'acceptance', column: 'decided_by', time: 'created_at' },
  { table: 'audit_event', column: 'actor', time: 'at' },
  { table: 'settings', column: 'updated_by', time: 'updated_at' },
  // Customer contact mapping: the value is the portal customer's account ID.
  {
    table: 'settings',
    column: 'setting_value',
    time: 'updated_at',
    where: "setting_key LIKE 'contact:%'",
  },
];

/** Columns holding JSON with account IDs inside, read page by page in primary-key order. */
const JSON_SOURCES: readonly {
  table: string;
  columns: readonly string[];
  time: string;
  order: string;
}[] = [
  { table: 'commitment', columns: ['pending_audit'], time: 'created_at', order: 'id' },
  { table: 'audit_event', columns: ['before_json', 'after_json'], time: 'at', order: 'id' },
  {
    table: 'notification_dedupe',
    columns: ['payload'],
    time: 'created_at',
    order: 'commitment_id, from_status, to_status, on_date',
  },
  // Discovery decisions (`by`) and the settings-side audit outbox are JSON values.
  { table: 'settings', columns: ['setting_value'], time: 'updated_at', order: 'setting_key' },
];

const PAGE = 500;
/** Registry writes bind at most this many accounts per statement. */
const CHUNK = 100;

function chunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
}

function assertErasable(accountId: string): void {
  if (!isReportableAccountId(accountId)) {
    throw new Error('Refusing to erase a value that is not an Atlassian account ID.');
  }
}

export class SqlPersonalDataStore implements PersonalDataStore {
  constructor(private readonly db: SqlExecutor) {}

  async scan(): Promise<readonly StoredAccount[]> {
    const oldest = new Map<string, IsoInstant>();
    const see = (id: string, at: IsoInstant): void => {
      const known = oldest.get(id);
      if (known === undefined || Date.parse(at) < Date.parse(known)) oldest.set(id, at);
    };

    for (const s of SCAN_COLUMNS) {
      const rows = await this.db.query(
        `SELECT ${s.column} AS account_id, MIN(${s.time}) AS first_at FROM ${s.table}
         WHERE ${s.column} IS NOT NULL${s.where === undefined ? '' : ` AND ${s.where}`}
         GROUP BY ${s.column}`,
        [],
      );
      for (const row of rows) {
        const r = new RowReader(s.table, row);
        const id = r.stringOrNull('account_id');
        if (isReportableAccountId(id)) see(id, r.instant('first_at'));
      }
    }

    for (const s of JSON_SOURCES) {
      const notNull = s.columns.map((c) => `${c} IS NOT NULL`).join(' OR ');
      for (let offset = 0; ; offset += PAGE) {
        const rows = await this.db.query(
          `SELECT ${s.columns.join(', ')}, ${s.time} AS row_at FROM ${s.table}
           WHERE ${notNull} ORDER BY ${s.order} LIMIT ${PAGE} OFFSET ${offset}`,
          [],
        );
        for (const row of rows) {
          const r = new RowReader(s.table, row);
          const at = r.instant('row_at');
          for (const c of s.columns)
            for (const id of accountIdsInJson(r.stringOrNull(c))) see(id, at);
        }
        if (rows.length < PAGE) break;
      }
    }

    return [...oldest].map(([accountId, firstSeenAt]) => ({ accountId, firstSeenAt }));
  }

  /**
   * One statement per location (Forge SQL has no transactions); each is idempotent, so a partial
   * failure is finished by the next run. Order: outboxes before audit_event, so an event copied from
   * an outbox meanwhile is already erased. JSON values are matched as whole quoted strings (plain and
   * JSON-in-a-string escaped), never as substrings, so other IDs and free text are untouched.
   */
  async erase(accountId: string): Promise<number> {
    assertErasable(accountId);
    const t = ERASED_ACCOUNT_ID;
    const swap = [`"${accountId}"`, `"${t}"`, `\\"${accountId}\\"`, `\\"${t}\\"`];
    // Safe as a LIKE pattern: the account ID alphabet has no %, _ or backslash (checked above).
    const contains = `%${accountId}%`;
    const json = (table: string, column: string, extra = ''): [string, string[]] => [
      `UPDATE ${table} SET ${column} = REPLACE(REPLACE(${column}, ?, ?), ?, ?)${extra}
       WHERE ${column} LIKE ?`,
      [...swap, contains],
    ];
    const plain = (table: string, column: string, extra = ''): [string, string[]] => [
      `UPDATE ${table} SET ${column} = ?${extra} WHERE ${column} = ?`,
      [t, accountId],
    ];
    const bump = ', row_version = row_version + 1';

    const statements: [string, string[]][] = [
      json('commitment', 'pending_audit'),
      [
        `DELETE FROM settings WHERE setting_key LIKE 'contact:%' AND setting_value = ?`,
        [accountId],
      ],
      json('settings', 'setting_value'),
      plain('settings', 'updated_by'),
      // A commitment change moves the row version, so a save based on the old row cannot write the
      // erased ID back (it fails its compare-and-set and is retried on fresh data).
      plain('commitment', 'owner_account_id', bump),
      plain('commitment', 'created_by', bump),
      plain('commitment', 'updated_by', bump),
      plain('commitment_link', 'created_by'),
      plain('commitment_link', 'removed_by'),
      plain('acceptance', 'customer_account_id'),
      plain('acceptance', 'decided_by'),
      json('notification_dedupe', 'payload'),
      plain('audit_event', 'actor'),
      json('audit_event', 'before_json'),
      json('audit_event', 'after_json'),
    ];
    let changed = 0;
    for (const [sql, params] of statements) {
      changed += (await this.db.execute(sql, params)).affectedRows;
    }
    return changed;
  }
}

export class SqlAccountRegistry implements AccountRegistry {
  constructor(private readonly db: SqlExecutor) {}

  async list(): Promise<readonly RegisteredAccount[]> {
    const rows = await this.db.query(
      'SELECT account_id, stored_since, last_reported_at FROM account_reference ORDER BY account_id',
      [],
    );
    return rows.map((row) => {
      const r = new RowReader('account_reference', row);
      return {
        accountId: r.string('account_id', 128),
        storedSince: r.instant('stored_since'),
        lastReportedAt: r.instantOrNull('last_reported_at'),
      };
    });
  }

  async add(entries: readonly StoredAccount[]): Promise<void> {
    const valid = entries.filter((e) => isReportableAccountId(e.accountId));
    for (const part of chunks(valid)) {
      await this.db.execute(
        `INSERT IGNORE INTO account_reference (account_id, stored_since, last_reported_at)
         VALUES ${part.map(() => '(?, ?, NULL)').join(', ')}`,
        part.flatMap((e) => [e.accountId, instantToSql(e.firstSeenAt)]),
      );
    }
  }

  async remove(accountIds: readonly string[]): Promise<void> {
    for (const part of chunks(accountIds)) {
      await this.db.execute(
        `DELETE FROM account_reference WHERE account_id IN (${part.map(() => '?').join(', ')})`,
        part,
      );
    }
  }

  async markReported(accountIds: readonly string[], at: IsoInstant): Promise<void> {
    for (const part of chunks(accountIds)) {
      await this.db.execute(
        `UPDATE account_reference SET last_reported_at = ?
         WHERE account_id IN (${part.map(() => '?').join(', ')})`,
        [instantToSql(at), ...part],
      );
    }
  }

  async restart(accountId: string, at: IsoInstant): Promise<void> {
    await this.db.execute('UPDATE account_reference SET stored_since = ? WHERE account_id = ?', [
      instantToSql(at),
      accountId,
    ]);
  }
}
