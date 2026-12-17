import { describe, expect, it } from 'vitest';

import type { SetupState, SetupStatus, SetupStep } from '../../../src/application/setup-status';
import {
  nextStep,
  SETUP_ACTION_LABEL,
  SETUP_STATE_GLYPH,
  SETUP_STATE_LABEL,
  setupHeadline,
  setupProgress,
} from '../../../src/frontend/setup-view';

const STATES: readonly SetupState[] = [
  'NOT_STARTED',
  'IN_PROGRESS',
  'COMPLETED',
  'NEEDS_ATTENTION',
  'UNAVAILABLE',
];

const step = (key: SetupStep['key'], state: SetupState): SetupStep => ({
  key,
  title: key,
  state,
  evidence: '',
  target: null,
  note: null,
});

const status = (...states: SetupState[]): SetupStatus => ({
  steps: states.map((s, i) =>
    step((['record', 'activate', 'link', 'acceptance', 'events'] as const)[i] ?? 'record', s),
  ),
  complete: false,
  truncated: false,
});

describe('setup checklist wording', () => {
  it('every state has a word and a glyph, and the words are distinct', () => {
    expect(new Set(STATES.map((s) => SETUP_STATE_LABEL[s])).size).toBe(STATES.length);
    for (const s of STATES) expect(SETUP_STATE_GLYPH[s]).not.toBe('');
  });

  it('counts only the steps the person can act on', () => {
    const s = status('COMPLETED', 'COMPLETED', 'IN_PROGRESS', 'UNAVAILABLE', 'UNAVAILABLE');
    expect(setupProgress(s)).toEqual({ done: 2, of: 3 });
    expect(setupHeadline(s)).toBe('2 of 3 steps done');
  });

  it('points first at what needs attention, then at the first unfinished step', () => {
    expect(
      nextStep(status('COMPLETED', 'NOT_STARTED', 'NEEDS_ATTENTION', 'NOT_STARTED', 'NOT_STARTED'))
        ?.key,
    ).toBe('link');
    expect(
      nextStep(status('COMPLETED', 'COMPLETED', 'IN_PROGRESS', 'NOT_STARTED', 'NOT_STARTED'))?.key,
    ).toBe('link');
    expect(
      nextStep(status('COMPLETED', 'COMPLETED', 'COMPLETED', 'UNAVAILABLE', 'UNAVAILABLE')),
    ).toBeNull();
  });

  it('every action says what it does', () => {
    for (const label of Object.values(SETUP_ACTION_LABEL)) expect(label.length).toBeGreaterThan(3);
  });
});
