import type { AutomationState } from '../application/automation-status';

/** Words and tone for each state. "Working" is only ever shown for observed evidence. */
export const STATE_LABEL: Record<AutomationState, string> = {
  OBSERVED: 'Working',
  WAITING: 'Waiting for first activity',
  ATTENTION: 'Needs attention',
  NEEDS_SETUP: 'Needs setup',
};

export const STATE_GLYPH: Record<AutomationState, string> = {
  OBSERVED: '✓',
  WAITING: '…',
  ATTENTION: '!',
  NEEDS_SETUP: '!',
};

/** `2026-12-16T09:00:00.000Z` -> `Dec 16, 2026, 09:00 UTC`; null reads as "No activity yet". */
export function describeInstant(at: string | null): string {
  if (at === null) return 'No activity yet';
  const parsed = new Date(at);
  if (Number.isNaN(parsed.getTime())) return 'No activity yet';
  const text = new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(parsed);
  return `${text.replace(' ', ' ')} UTC`;
}

const ERROR_WORDS: Record<string, string> = {
  JIRA_UNAVAILABLE: 'Jira could not be reached',
  RATE_LIMITED: 'Jira asked Kept to slow down',
  PERMISSION_DENIED: 'Jira did not allow the read',
  NOT_FOUND: 'The issue no longer exists',
};

/** A stored error code in words; an unknown code is shown as is rather than guessed at. */
export function describeError(code: string | null): string {
  if (code === null) return 'No error code recorded';
  return ERROR_WORDS[code] ?? code;
}

const EVENT_WORDS: Record<string, string> = {
  'avi:jira:updated:issue': 'Issue updated',
  'avi:jira:deleted:issue': 'Issue deleted',
  'avi:jira:updated:version': 'Version updated',
  'avi:jira:released:version': 'Version released',
  'avi:jira:unreleased:version': 'Version unreleased',
  'avi:jira:deleted:version': 'Version deleted',
  'avi:jira:merged:version': 'Version merged',
  AT_RISK: 'At-risk notification',
  BREACHED: 'Breached notification',
  UNKNOWN: 'Unverified notification',
};

export function describeSource(name: string): string {
  return EVENT_WORDS[name] ?? name;
}
