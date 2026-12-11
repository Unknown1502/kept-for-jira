import { PersistenceError } from '../../application/errors';
import { parseDateOnly, parseInstant } from '../../domain/shared/dates';
import type { DateOnly, IsoInstant } from '../../domain/shared/dates';
import { parseMinorUnits } from '../../domain/shared/money';
import type { MinorUnits } from '../../domain/shared/money';
import { parseUuid } from '../../domain/shared/ids';
import type { Uuid } from '../../domain/shared/ids';

const SQL_INSTANT_RE = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?Z?$/;
const SQL_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** `2026-12-12T09:30:00.000Z` -> `2026-12-12 09:30:00.000` (DATETIME(3), UTC). */
export function instantToSql(instant: IsoInstant): string {
  return instant.replace('T', ' ').replace(/Z$/, '');
}

/** Money is bound as a string: BIGINT round-trips as a string on Forge SQL. */
export function minorUnitsToSql(value: MinorUnits): string {
  return String(value);
}

/**
 * Reads typed values out of an untrusted row (`unknown` in, domain value out). A value that does
 * not satisfy the domain type is a corrupt row: it fails loudly with the table and column only —
 * never the value, which could be ARR or free text — instead of leaking an invalid object upward.
 */
export class RowReader {
  constructor(
    private readonly table: string,
    private readonly row: Readonly<Record<string, unknown>>,
  ) {}

  private bad(column: string): never {
    throw new PersistenceError('CORRUPT_ROW', 'A stored row failed validation.', {
      table: this.table,
      column,
    });
  }

  private raw(column: string): unknown {
    return this.row[column];
  }

  string(column: string, maxLength = 65_535): string {
    const v = this.raw(column);
    if (typeof v !== 'string' || v.length > maxLength) return this.bad(column);
    return v;
  }

  stringOrNull(column: string, maxLength = 65_535): string | null {
    const v = this.raw(column);
    if (v === null || v === undefined) return null;
    if (typeof v !== 'string' || v.length > maxLength) return this.bad(column);
    return v;
  }

  int(column: string): number {
    const v = this.raw(column);
    if (typeof v === 'number' && Number.isSafeInteger(v)) return v;
    if (typeof v === 'string' && /^-?\d{1,15}$/.test(v)) return Number(v);
    return this.bad(column);
  }

  intOrNull(column: string): number | null {
    const v = this.raw(column);
    return v === null || v === undefined ? null : this.int(column);
  }

  bool(column: string): boolean {
    const v = this.raw(column);
    if (v === 1 || v === '1' || v === true) return true;
    if (v === 0 || v === '0' || v === false) return false;
    return this.bad(column);
  }

  uuid(column: string): Uuid {
    const v = this.raw(column);
    const parsed = typeof v === 'string' ? parseUuid(v, column) : null;
    return parsed?.ok === true ? parsed.value : this.bad(column);
  }

  uuidOrNull(column: string): Uuid | null {
    const v = this.raw(column);
    return v === null || v === undefined ? null : this.uuid(column);
  }

  money(column: string): MinorUnits {
    const parsed = parseMinorUnits(this.raw(column));
    return parsed.ok ? parsed.value : this.bad(column);
  }

  date(column: string): DateOnly {
    const v = this.raw(column);
    if (typeof v !== 'string' || !SQL_DATE_RE.test(v)) return this.bad(column);
    const parsed = parseDateOnly(v);
    return parsed.ok ? parsed.value : this.bad(column);
  }

  dateOrNull(column: string): DateOnly | null {
    const v = this.raw(column);
    return v === null || v === undefined ? null : this.date(column);
  }

  instant(column: string): IsoInstant {
    const v = this.raw(column);
    const match = typeof v === 'string' ? SQL_INSTANT_RE.exec(v) : null;
    if (match === null) return this.bad(column);
    const [, day, time, fraction] = match as unknown as [
      string,
      string,
      string,
      string | undefined,
    ];
    const parsed = parseInstant(`${day}T${time}.${(fraction ?? '').padEnd(3, '0').slice(0, 3)}Z`);
    return parsed.ok ? parsed.value : this.bad(column);
  }

  instantOrNull(column: string): IsoInstant | null {
    const v = this.raw(column);
    return v === null || v === undefined ? null : this.instant(column);
  }

  oneOf<T extends string>(column: string, allowed: readonly T[]): T {
    const v = this.raw(column);
    const hit = allowed.find((a) => a === v);
    return hit ?? this.bad(column);
  }
}
