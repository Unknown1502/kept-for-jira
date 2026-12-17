import type { SetupState, SetupStatus, SetupStep, SetupTarget } from '../application/setup-status';

/** Words, glyphs and the headline for the setup checklist. Pure; no state, no decisions. */
export const SETUP_STATE_LABEL: Readonly<Record<SetupState, string>> = {
  NOT_STARTED: 'Not started',
  IN_PROGRESS: 'In progress',
  COMPLETED: 'Completed',
  NEEDS_ATTENTION: 'Needs attention',
  UNAVAILABLE: 'Unavailable',
};

/** The word always accompanies the glyph, so the state never depends on colour alone. */
export const SETUP_STATE_GLYPH: Readonly<Record<SetupState, string>> = {
  NOT_STARTED: '○',
  IN_PROGRESS: '◔',
  COMPLETED: '✓',
  NEEDS_ATTENTION: '▲',
  UNAVAILABLE: '–',
};

export const SETUP_ACTION_LABEL: Readonly<Record<SetupTarget, string>> = {
  create: 'New commitment',
  ledger: 'Show the commitments',
  unlinked: 'Show unlinked commitments',
  settings: 'Open Settings',
  automation: 'Open Automation',
};

/** How many of the steps the person can act on are completed. */
export function setupProgress(status: SetupStatus): { done: number; of: number } {
  const counted = status.steps.filter((s) => s.state !== 'UNAVAILABLE');
  return { done: counted.filter((s) => s.state === 'COMPLETED').length, of: counted.length };
}

export function setupHeadline(status: SetupStatus): string {
  const { done, of } = setupProgress(status);
  return `${String(done)} of ${String(of)} steps done`;
}

/** The first step that still wants the person's attention, for the collapsed summary. */
export function nextStep(status: SetupStatus): SetupStep | null {
  return (
    status.steps.find((s) => s.state === 'NEEDS_ATTENTION') ??
    status.steps.find((s) => s.state === 'NOT_STARTED' || s.state === 'IN_PROGRESS') ??
    null
  );
}
