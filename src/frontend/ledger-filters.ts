import type { LedgerQuery } from '../application/presentation/ledger-view';
import { BUCKET_LABEL } from '../application/presentation/status';
import { DEFAULT_QUERY, DUE_OPTIONS, LINKED_OPTIONS } from './view-model';

/**
 * The ledger's ready-made views and its active-filter chips. Pure. A built-in view is only a
 * named query: choosing it sends the same query the filter controls would, so the answer always
 * comes from the server and nothing here is stored. (Views a person creates and keeps are not
 * offered, because nothing yet persists them.)
 */
export interface LedgerViewPreset {
  readonly id: string;
  readonly label: string;
  readonly query: LedgerQuery;
}

function preset(id: string, label: string, patch: Partial<LedgerQuery>): LedgerViewPreset {
  return { id, label, query: { ...DEFAULT_QUERY, ...patch } };
}

export const BUILT_IN_VIEWS: readonly LedgerViewPreset[] = [
  preset('all', 'All commitments', {}),
  preset('at-risk', 'At risk', { bucket: 'AT_RISK' }),
  preset('breached', 'Breached', { bucket: 'BREACHED' }),
  preset('watch', 'Watch list', { bucket: 'WATCH' }),
  preset('unlinked', 'Unlinked', { linked: 'UNLINKED' }),
  // A delivered promise is, by definition, one the customer has not yet confirmed.
  preset('awaiting', 'Awaiting customer acceptance', { bucket: 'DELIVERED' }),
  preset('recent', 'Recently changed', { sort: 'updated', direction: 'desc' }),
  preset('mine', 'My commitments', { owner: 'ME' }),
];

const SAME_FIELDS = [
  'bucket',
  'search',
  'customer',
  'due',
  'linked',
  'owner',
  'sort',
  'direction',
] as const;

/** The built-in view the query is exactly equal to (ignoring the page), or null. */
export function activeView(query: LedgerQuery): LedgerViewPreset | null {
  return BUILT_IN_VIEWS.find((v) => SAME_FIELDS.every((f) => v.query[f] === query[f])) ?? null;
}

export interface ActiveFilter {
  readonly key: string;
  readonly label: string;
  /** Applying this to the query removes just this filter. */
  readonly clear: Partial<LedgerQuery>;
}

const SEARCH_CHIP_MAX = 24;

/** One chip per narrowing filter, in a stable order. Sorting is not a filter and has no chip. */
export function activeFilters(query: LedgerQuery): readonly ActiveFilter[] {
  const chips: ActiveFilter[] = [];
  if (query.bucket !== 'ALL') {
    chips.push({
      key: 'bucket',
      label: `Risk: ${BUCKET_LABEL[query.bucket]}`,
      clear: { bucket: 'ALL' },
    });
  }
  if (query.search !== '') {
    const text =
      query.search.length > SEARCH_CHIP_MAX
        ? `${query.search.slice(0, SEARCH_CHIP_MAX)}…`
        : query.search;
    chips.push({ key: 'search', label: `Search: ${text}`, clear: { search: '' } });
  }
  if (query.customer !== null) {
    chips.push({
      key: 'customer',
      label: `Customer: ${query.customer}`,
      clear: { customer: null },
    });
  }
  if (query.due !== 'ANY') {
    const label = DUE_OPTIONS.find((o) => o.value === query.due)?.label ?? 'Contract date';
    chips.push({ key: 'due', label, clear: { due: 'ANY' } });
  }
  if (query.linked !== 'ANY') {
    const label = LINKED_OPTIONS.find((o) => o.value === query.linked)?.label ?? 'Jira work';
    chips.push({ key: 'linked', label, clear: { linked: 'ANY' } });
  }
  if (query.owner === 'ME') {
    chips.push({ key: 'owner', label: 'Owner: me', clear: { owner: 'ANY' } });
  }
  return chips;
}
