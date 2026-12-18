import type { ProtectionAction, ProtectionSeverity } from '../application/protection-actions';
import type { CoverageArea, ProtectionCenterView } from '../application/protection-center';
import { formatDate } from '../application/presentation/format';

/**
 * Words and groups for the Promise Protection screen. Nothing here ranks, scores or decides what
 * is a problem: the server did that. This only filters the server's list and words what it sent.
 */

export type ProtectionFilter = 'ALL' | 'CRITICAL' | 'ATTENTION' | 'EVIDENCE' | 'CUSTOMER';

export const FILTERS: readonly { key: ProtectionFilter; label: string }[] = [
  { key: 'ALL', label: 'All actions' },
  { key: 'CRITICAL', label: 'Critical' },
  { key: 'ATTENTION', label: 'Needs attention' },
  { key: 'EVIDENCE', label: 'Evidence gaps' },
  { key: 'CUSTOMER', label: 'Customer follow-up' },
];

export function matchesFilter(a: ProtectionAction, filter: ProtectionFilter): boolean {
  switch (filter) {
    case 'ALL':
      return true;
    case 'CRITICAL':
      return a.severity === 'CRITICAL';
    case 'ATTENTION':
      return a.severity === 'HIGH' || a.severity === 'MEDIUM';
    case 'EVIDENCE':
      return a.category === 'UNOWNED_WORK' || a.category === 'WEAK_EVIDENCE';
    case 'CUSTOMER':
      return a.category === 'PENDING_ACCEPTANCE';
  }
}

/** The server's order is kept: a filter only removes. */
export function filterActions(
  actions: readonly ProtectionAction[],
  filter: ProtectionFilter,
): ProtectionAction[] {
  return actions.filter((a) => matchesFilter(a, filter));
}

export function filterCounts(
  actions: readonly ProtectionAction[],
): Readonly<Record<ProtectionFilter, number>> {
  const counts: Record<ProtectionFilter, number> = {
    ALL: 0,
    CRITICAL: 0,
    ATTENTION: 0,
    EVIDENCE: 0,
    CUSTOMER: 0,
  };
  for (const a of actions) {
    for (const f of FILTERS) if (matchesFilter(a, f.key)) counts[f.key] += 1;
  }
  return counts;
}

export function areaProblems(view: ProtectionCenterView): CoverageArea[] {
  return view.coverage.filter((c) => c.state !== 'EVALUATED');
}

const plural = (n: number, word: string): string => `${String(n)} ${word}${n === 1 ? '' : 's'}`;

/**
 * What to show when the list is empty. An area Kept could not read is never described as clean:
 * the title then stops claiming there is nothing to do.
 */
export function emptyState(
  view: ProtectionCenterView,
  filter: ProtectionFilter,
): { title: string; detail: string } {
  if (view.tracked === 0) {
    return {
      title: 'No commitments are recorded yet.',
      detail: 'Record a promise to a customer and Kept will show here what needs protecting.',
    };
  }
  if (view.actions.length > 0 && filter !== 'ALL') {
    return {
      title: 'Nothing in this view.',
      detail: 'Other actions exist. Choose All actions to see them.',
    };
  }
  const last =
    view.lastEvaluatedOn === null
      ? 'No promise has been evaluated yet.'
      : `Latest stored evaluation: ${formatDate(view.lastEvaluatedOn)}.`;
  const unavailable = view.coverage.filter((c) => c.state === 'UNAVAILABLE');
  if (unavailable.length > 0) {
    return {
      title: 'No actions found in the areas Kept could evaluate.',
      detail: `${unavailable.map((c) => `${c.label}: ${c.note}`).join(' ')} ${last}`,
    };
  }
  return {
    title: 'No immediate promise protection actions.',
    detail: `Kept checked ${plural(view.open, 'open promise')} against stored forecasts, Jira delivery evidence and customer acceptance. ${last}`,
  };
}

export function freshnessText(a: ProtectionAction): string {
  switch (a.freshness) {
    case 'TODAY':
      return 'Evaluated today';
    case 'EARLIER':
      return a.evidenceOn === null
        ? 'Evaluated earlier'
        : `Last evaluated ${formatDate(a.evidenceOn)}`;
    case 'NOT_EVALUATED':
      return 'Not evaluated yet';
    case 'NOT_APPLICABLE':
      return '';
  }
}

export function severityTone(severity: ProtectionSeverity): {
  label: string;
  tone: 'danger' | 'warning' | 'info' | 'neutral';
} {
  switch (severity) {
    case 'CRITICAL':
      return { label: 'Critical', tone: 'danger' };
    case 'HIGH':
      return { label: 'High', tone: 'warning' };
    case 'MEDIUM':
      return { label: 'Medium', tone: 'info' };
    case 'LOW':
      return { label: 'Low', tone: 'neutral' };
  }
}
