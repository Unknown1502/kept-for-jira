import { useState } from 'react';
import type { ReactNode } from 'react';

import type { CommitmentDetail } from '../application/ledger-service';
import type { CommitmentViewModel } from '../application/presentation/commitment-view';
import type { ReevaluationResult } from '../application/reevaluate';
import type { EditorCommitmentView } from '../application/views';
import { AcceptanceRecoveryDialog } from './AcceptanceRecoveryDialog';
import { ActionDialog } from './ActionDialog';
import { callApi } from './api';
import {
  AcceptanceCard,
  ContractCard,
  EvidenceCard,
  LifecycleCard,
  MetricsBand,
  NextStep,
  OwnerName,
  SameWorkCard,
  StateRow,
  TimelineCard,
  WhyCard,
} from './DetailParts';
import { allowedActions, subtitle } from './detail-view-model';
import { EvidenceQualityCard } from './EvidenceQualityCard';
import { ForecastDriftCard } from './ForecastDriftCard';
import { LinkedWork } from './LinkedWork';
import { PromiseDeltaFull } from './PromiseDelta';
import { Banner, Btn, ErrorBanner, Loading } from './ui';
import { useShortcut } from './ShortcutHost';
import { useRemote } from './use-remote';
import { retainedNotice } from './view-model';

type DialogKind = null | 'renegotiate' | 'waive' | 'ready' | 'resolve-request' | 'retry-request';

interface Props {
  readonly id: string;
  readonly isEditor: boolean;
  readonly onBack: () => void;
  readonly onEdit: (commitment: EditorCommitmentView) => void;
  /** Opens another commitment (the "same Jira work" card). */
  readonly onOpen: (id: string) => void;
  /** Opens the printable Proof Pack of this commitment. */
  readonly onProofPack: (id: string) => void;
}

export function DetailView({
  id,
  isEditor,
  onBack,
  onEdit,
  onOpen,
  onProofPack,
}: Props): ReactNode {
  const model = useRemote<CommitmentViewModel>(
    () => callApi<CommitmentViewModel>('getCommitmentView', { id }),
    id,
  );
  // Links (with Jira ids, needed to unlink) and the editable shape come from the editor read.
  const editor = useRemote<CommitmentDetail>(
    () => callApi<CommitmentDetail>('getCommitment', { id }),
    id,
  );
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [manageLinks, setManageLinks] = useState(false);
  // Bumped on every reload so the cards that fetch their own data (evidence, drift) reload too.
  const [revision, setRevision] = useState(0);
  const [actionError, setActionError] = useState<{ code: string; message: string } | null>(null);

  const reloadAll = (): void => {
    model.reload();
    editor.reload();
    setRevision((r) => r + 1);
  };
  useShortcut('refresh', () => {
    if (model.loading) return false;
    reloadAll();
    return true;
  });

  const closeDialog = (): void => {
    setDialog(null);
    setActionError(null);
  };

  const run = async (
    name: string,
    payload: Record<string, unknown>,
    success: string,
  ): Promise<void> => {
    setBusy(true);
    setActionError(null);
    setNotice(null);
    const r = await callApi<unknown>(name, { id, ...payload });
    setBusy(false);
    if (r.ok) {
      closeDialog();
      setNotice(success);
      reloadAll();
      return;
    }
    setActionError(r.error);
  };

  const v = model.data;
  if (v === null) {
    return (
      <div className="stack-lg">
        <div>
          <Btn onClick={onBack}>Back to commitments</Btn>
        </div>
        {model.error !== null ? (
          <ErrorBanner error={model.error} onRetry={model.reload} />
        ) : (
          <Loading label="Loading commitment" />
        )}
      </div>
    );
  }

  const detail = editor.data;
  const editable = detail !== null && 'arr' in detail.commitment ? detail.commitment : null;
  const canAct = isEditor && v.canEdit;
  const actions = allowedActions(v.lifecycleState, canAct, editable !== null);
  const rowVersion = detail?.commitment.rowVersion ?? v.rowVersion;

  const reevaluate = async (): Promise<void> => {
    setBusy(true);
    setActionError(null);
    setNotice(null);
    const saved = await callApi<ReevaluationResult>('reevaluateCommitment', { id });
    if (saved.ok) {
      setBusy(false);
      setNotice('Re-evaluated from current Jira data.');
      reloadAll();
      return;
    }
    // Saving failed (for example Jira is unreachable): still show a read-only preview, labelled.
    const preview = await callApi<{ explanation: string }>('previewEvaluation', { id });
    setBusy(false);
    if (preview.ok) setNotice(`Preview only, not saved: ${preview.data.explanation}`);
    setActionError(saved.error);
  };

  const activate = (): void => {
    void run('activateCommitment', { expectedRowVersion: rowVersion }, 'Commitment activated.');
  };

  const step = v.nextStep.action;
  const runStep = (): void => {
    if (step.kind === 'activate') activate();
    else if (step.kind === 'renegotiate') setDialog('renegotiate');
    else if (step.kind === 'mark-ready') setDialog('ready');
    else if (step.kind === 'resolve-request') setDialog('resolve-request');
    else if (step.kind === 'retry-request') setDialog('retry-request');
  };

  return (
    <div className="stack-lg">
      <div className="stack-sm">
        <nav className="row crumbs" aria-label="Breadcrumb">
          <Btn kind="link" onClick={onBack}>
            Commitments
          </Btn>
          <span className="muted" aria-hidden="true">
            /
          </span>
          <span className="muted" aria-current="page">
            {v.reference}
          </span>
        </nav>
        <div className="row-between">
          <div className="stack-sm" style={{ gap: 2 }}>
            <div className="row">
              <h1>{v.title}</h1>
            </div>
            <div className="row muted">
              <span>{`${subtitle(v)} · Owner`}</span>
              <OwnerName accountId={v.ownerAccountId} />
            </div>
          </div>
          <div className="row">
            {v.lifecycleState === 'DRAFT' ? null : (
              <Btn
                onClick={() => {
                  onProofPack(id);
                }}
              >
                Proof Pack
              </Btn>
            )}
            {actions.activate || actions.renegotiate || actions.waive ? (
              <>
                {actions.activate ? (
                  <Btn kind="primary" disabled={busy} onClick={activate}>
                    Save and activate
                  </Btn>
                ) : null}
                {actions.renegotiate ? (
                  <Btn
                    disabled={busy}
                    onClick={() => {
                      setDialog('renegotiate');
                    }}
                  >
                    Renegotiate date
                  </Btn>
                ) : null}
                {actions.waive ? (
                  <Btn
                    disabled={busy}
                    onClick={() => {
                      setDialog('waive');
                    }}
                  >
                    Waive...
                  </Btn>
                ) : null}
              </>
            ) : null}
          </div>
        </div>
      </div>

      {model.error !== null ? (
        <Banner appearance="warning" title="Could not refresh">
          {retainedNotice(model.loadedAt ?? 'earlier')}
        </Banner>
      ) : null}
      {notice !== null ? <Banner appearance="info">{notice}</Banner> : null}
      {actionError !== null && dialog === null ? <ErrorBanner error={actionError} /> : null}

      <div className="detail">
        <div className="stack-lg detail-main">
          <section className="card">
            <div className="card-b stack-lg">
              <StateRow v={v} />
              <h2 className="sentence">{v.sentence}</h2>
              {v.delta !== null ? (
                <PromiseDeltaFull geometry={v.delta} labels={v.deltaLabels} />
              ) : null}
            </div>
            <MetricsBand v={v} />
          </section>

          {v.why !== null ? (
            <WhyCard
              why={v.why}
              busy={busy}
              onReevaluate={
                actions.reevaluate
                  ? () => {
                      void reevaluate();
                    }
                  : null
              }
            />
          ) : null}

          <NextStep v={v} canAct={canAct} busy={busy} onRun={runStep} />

          <EvidenceCard rows={v.evidence} note={v.evidenceNote}>
            {detail !== null && canAct ? (
              <div className="stack">
                <div>
                  <Btn
                    kind="subtle"
                    aria-expanded={manageLinks}
                    onClick={() => {
                      setManageLinks(!manageLinks);
                    }}
                  >
                    {manageLinks ? 'Hide linked work' : 'Manage linked work'}
                  </Btn>
                </div>
                {manageLinks || v.evidence.length === 0 ? (
                  <LinkedWork
                    commitmentId={id}
                    links={detail.links}
                    isEditor={canAct}
                    locked={!actions.waive}
                    onChanged={reloadAll}
                  />
                ) : null}
              </div>
            ) : null}
          </EvidenceCard>

          <EvidenceQualityCard id={id} revision={revision} />

          <ForecastDriftCard id={id} revision={revision} />

          <TimelineCard entries={v.timeline} />
        </div>

        <div className="stack-lg detail-rail">
          <LifecycleCard v={v} />
          <AcceptanceCard v={v} />
          <ContractCard
            v={v}
            onEdit={
              actions.edit && editable !== null
                ? () => {
                    onEdit(editable);
                  }
                : null
            }
          />
          <SameWorkCard related={v.related} onOpen={onOpen} />
        </div>
      </div>

      {dialog === 'resolve-request' || dialog === 'retry-request' ? (
        <AcceptanceRecoveryDialog
          mode={dialog === 'retry-request' ? 'retry' : 'resolve'}
          id={id}
          reference={v.reference}
          onClose={closeDialog}
          onDone={(message) => {
            closeDialog();
            setNotice(message);
            reloadAll();
          }}
        />
      ) : dialog !== null ? (
        <ActionDialog
          kind={dialog}
          id={id}
          reference={v.reference}
          rowVersion={rowVersion}
          dueDate={detail?.commitment.dueDate ?? ''}
          contractDateLabel={v.contract.contractDate}
          onClose={closeDialog}
          onDone={(message) => {
            closeDialog();
            setNotice(message);
            reloadAll();
          }}
        />
      ) : null}
    </div>
  );
}
