import type { ReactNode } from 'react';

import type { EvidenceQualityView } from '../application/evidence-quality';
import { formatDate } from '../application/presentation/format';
import { callApi } from './api';
import { Card } from './DetailParts';
import { cardKey } from './detail-view-model';
import { headlineOf, RISK_SEPARATION_NOTE, unverifiedText } from './evidence-quality-view';
import { Btn, ErrorBanner, JiraLink, Loading } from './ui';
import { useRemote } from './use-remote';

const GLYPH = { ok: '✓', attention: '▲', unknown: '?' } as const;

/** The flags themselves. Glyph + words, never colour alone. */
export function EvidenceQualityBody({
  id,
  revision = 0,
}: {
  id: string;
  /** Bumped by the host when the commitment was re-evaluated or edited. */
  revision?: number;
}): ReactNode {
  const remote = useRemote<EvidenceQualityView>(
    () => callApi<EvidenceQualityView>('getEvidenceQuality', { id }),
    cardKey(id, revision),
  );
  const q = remote.data;
  if (q === null) {
    return remote.error !== null ? (
      <ErrorBanner error={remote.error} onRetry={remote.reload} />
    ) : (
      <Loading label="Checking the linked Jira work" />
    );
  }
  const head = headlineOf(q);
  return (
    <div className="stack" data-testid="evidence-quality">
      <div className="row" style={{ alignItems: 'baseline' }}>
        <span className={`pill eq-${head.tone}`}>
          <span aria-hidden="true">{GLYPH[head.tone]}</span>
          {head.label}
        </span>
        <span className="muted">{head.sentence}</span>
        <Btn kind="subtle" disabled={remote.loading} onClick={remote.reload}>
          Check again
        </Btn>
      </div>

      {q.flags.length > 0 ? (
        <ul className="eq-list" aria-label="Evidence flags">
          {q.flags.map((f) => (
            <li key={`${f.issueId}:${f.kind}`} className="eq-item">
              <div>
                <b>
                  <JiraLink issueKey={f.issueKey} />
                </b>
                {` — ${f.title}`}
                <span className="muted sm">
                  {f.role === 'PRIMARY' ? ' · primary work' : ' · supporting work'}
                </span>
              </div>
              <div>{f.detail}</div>
              <div className="eq-value">{f.value}</div>
              {f.lastUpdated === null ? null : (
                <div className="muted sm">{`Last updated in Jira ${formatDate(f.lastUpdated)}`}</div>
              )}
              <div className="muted sm">{f.why}</div>
            </li>
          ))}
        </ul>
      ) : null}

      {q.unverified.length > 0 ? (
        <div className="stack-sm">
          <h3 className="eyebrow">Could not be checked</h3>
          <ul className="eq-list" aria-label="Checks that could not run">
            {q.unverified.map((u) => (
              <li key={`${u.issueKey}:${u.check}`} className="eq-item">
                {unverifiedText(u)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <p className="muted sm">{RISK_SEPARATION_NOTE}</p>
      <p className="muted sm">{`Read from Jira on ${formatDate(q.readOn as Parameters<typeof formatDate>[0])}. Flags: no assignee, no fix version, no update in 14 days, resolved but unreleased.`}</p>
    </div>
  );
}

export function EvidenceQualityCard({
  id,
  revision = 0,
}: {
  id: string;
  revision?: number;
}): ReactNode {
  return (
    <Card title="Evidence quality">
      <EvidenceQualityBody id={id} revision={revision} />
    </Card>
  );
}
