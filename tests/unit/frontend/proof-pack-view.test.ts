import { describe, expect, it } from 'vitest';

import { formatDate } from '../../../src/application/presentation/format';
import type { ProofPack } from '../../../src/application/proof-pack';
import type { DateOnly } from '../../../src/domain/shared/dates';
import {
  actorLabel,
  deliveryHeadline,
  fixVersionText,
  PRINT_HINT,
  statusLine,
} from '../../../src/frontend/proof-pack-view';

const d = (s: string): DateOnly => s as DateOnly;

describe('actorLabel', () => {
  it('names the engine and the customer, and leaves a person for the screen to resolve', () => {
    expect(actorLabel({ kind: 'engine', accountId: null })).toBe('Kept engine');
    expect(actorLabel({ kind: 'customer', accountId: null })).toBe('Customer contact');
    expect(actorLabel({ kind: 'person', accountId: 'acct-1' })).toBeNull();
  });
});

describe('statusLine', () => {
  const sections = (unavailable: string[]): ProofPack['sections'] =>
    (['FORECAST', 'EVIDENCE', 'DRIFT', 'ACCEPTANCE', 'AUDIT'] as const).map((key) => ({
      key,
      label: key === 'EVIDENCE' ? 'Jira delivery evidence' : key,
      state: unavailable.includes(key) ? ('UNAVAILABLE' as const) : ('AVAILABLE' as const),
      note: null,
    }));

  it('says complete only when every section was read', () => {
    expect(statusLine({ status: 'COMPLETE', sections: sections([]) })).toBe(
      'Complete. Every section was read.',
    );
  });

  it('names what could not be read instead of hiding it', () => {
    expect(statusLine({ status: 'INCOMPLETE', sections: sections(['EVIDENCE']) })).toBe(
      'Incomplete. Jira delivery evidence could not be read.',
    );
  });
});

describe('deliveryHeadline', () => {
  it('words a resolved date as Jira work, never as acceptance', () => {
    expect(
      deliveryHeadline({
        state: 'JIRA_WORK_RESOLVED',
        jiraWorkResolvedOn: d('2026-12-11'),
        note: '',
      }),
    ).toBe(`Jira work resolved on ${formatDate(d('2026-12-11'))}`);
    expect(deliveryHeadline({ state: 'NOT_DELIVERED', jiraWorkResolvedOn: null, note: '' })).toBe(
      'No delivery detected in Jira',
    );
  });
});

describe('fixVersionText', () => {
  it('keeps a resolved issue and a released version as two different facts', () => {
    expect(fixVersionText({ name: '4.2', released: false, releaseDate: d('2027-01-15') })).toBe(
      `4.2, release date ${formatDate(d('2027-01-15'))}, not released`,
    );
    expect(fixVersionText({ name: '4.1', released: true, releaseDate: d('2026-11-01') })).toBe(
      `4.1, release date ${formatDate(d('2026-11-01'))}, released`,
    );
    expect(fixVersionText({ name: '5.0', released: false, releaseDate: null })).toBe(
      '5.0, no release date, not released',
    );
  });
});

describe('PRINT_HINT', () => {
  it('describes the browser print dialog and does not claim a PDF was made', () => {
    expect(PRINT_HINT).toMatch(/print dialog/i);
    expect(PRINT_HINT).not.toMatch(/exported|generated a pdf/i);
  });
});
