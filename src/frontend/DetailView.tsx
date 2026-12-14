import {
  Box,
  Button,
  DatePicker,
  DynamicTable,
  Heading,
  Icon,
  Inline,
  Label,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  Textfield,
  User,
  ErrorMessage,
  HelperMessage,
} from '@forge/react';
import { useState } from 'react';
import type { ReactNode } from 'react';

import type { CommitmentDetail } from '../application/ledger-service';
import type {
  CommitmentViewModel,
  TimelineEntry,
} from '../application/presentation/commitment-view';
import type { ReevaluationResult } from '../application/reevaluate';
import type { EditorCommitmentView } from '../application/views';
import { callApi } from './api';
import { LinkedWork } from './LinkedWork';
import { surface } from './layout';
import {
  ArrValue,
  DemoScenarioTag,
  ErrorBanner,
  eventText,
  JiraIssueLink,
  LifecycleBadge,
  Loading,
  SlackValue,
  StatusBadge,
} from './parts';
import type { TextEvent } from './parts';
import { PromiseDeltaFull } from './PromiseDelta';
import { useRemote } from './use-remote';
import {
  renegotiateProblems,
  retainedNotice,
  WAIVER_REASON_MIN,
  waiverProblem,
} from './view-model';
import { lifecycleDisplay } from '../application/presentation/status';

type Dialog = null | 'renegotiate' | 'waive';

interface Props {
  readonly id: string;
  readonly isEditor: boolean;
  readonly onBack: () => void;
  readonly onEdit: (commitment: EditorCommitmentView) => void;
}

function Fact({ label, children }: { label: string; children: ReactNode }): ReactNode {
  return (
    <Stack space="space.0">
      <Text size="small" color="color.text.subtle">
        {label}
      </Text>
      {children}
    </Stack>
  );
}

const STAGE_GLYPH = { done: 'check-circle', current: 'clock' } as const;
const STAGE_WORD = { done: 'done', current: 'current', todo: 'not yet' } as const;

function Tracker({ tracker }: { tracker: CommitmentViewModel['lifecycleTracker'] }): ReactNode {
  return (
    <Inline space="space.200" shouldWrap alignBlock="center">
      {tracker.stages.map((s) => (
        <Inline key={s.label} space="space.050" alignBlock="center">
          {s.state === 'todo' ? null : <Icon glyph={STAGE_GLYPH[s.state]} label="" size="small" />}
          <Text weight={s.state === 'current' ? 'bold' : 'regular'}>
            {`${s.label} (${STAGE_WORD[s.state]})`}
          </Text>
        </Inline>
      ))}
      {tracker.waived ? <Lozenge appearance="default">Waived</Lozenge> : null}
    </Inline>
  );
}

function TimelineItem({ e }: { e: TimelineEntry }): ReactNode {
  return (
    <Box xcss={surface}>
      <Stack space="space.050">
        <Inline space="space.100" alignBlock="center" spread="space-between" shouldWrap>
          <Text weight="semibold">{e.title}</Text>
          <Text size="small" color="color.text.subtle">
            {e.when}
          </Text>
        </Inline>
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Lozenge appearance="default">{e.provenance}</Lozenge>
          {e.actorIsAccount ? <User accountId={e.actor} /> : <Text>{e.actor}</Text>}
        </Inline>
        {e.before !== null || e.after !== null ? (
          <Text>{`${e.before ?? '—'} → ${e.after ?? '—'}`}</Text>
        ) : null}
        {e.explanation !== null ? (
          <Text size="small" color="color.text.subtle">
            {e.explanation}
          </Text>
        ) : null}
      </Stack>
    </Box>
  );
}

export function DetailView({ id, isEditor, onBack, onEdit }: Props): ReactNode {
  const model = useRemote<CommitmentViewModel>(
    () => callApi<CommitmentViewModel>('getCommitmentView', { id }),
    id,
  );
  // Links (with Jira ids, needed to unlink) and the editable shape come from the editor read.
  const editor = useRemote<CommitmentDetail>(
    () => callApi<CommitmentDetail>('getCommitment', { id }),
    id,
  );
  const [dialog, setDialog] = useState<Dialog>(null);
  const [newDate, setNewDate] = useState('');
  const [reason, setReason] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ code: string; message: string } | null>(null);

  const reloadAll = (): void => {
    model.reload();
    editor.reload();
  };

  const closeDialog = (): void => {
    setDialog(null);
    setNewDate('');
    setReason('');
    setShowErrors(false);
    setActionError(null);
  };

  const run = async (
    name: string,
    payload: Record<string, unknown>,
    success: string,
  ): Promise<boolean> => {
    setBusy(true);
    setActionError(null);
    setNotice(null);
    const r = await callApi<unknown>(name, { id, ...payload });
    setBusy(false);
    if (r.ok) {
      closeDialog();
      setNotice(success);
      reloadAll();
      return true;
    }
    setActionError(r.error);
    return false;
  };

  const v = model.data;
  if (v === null) {
    return (
      <Stack space="space.200">
        <Box>
          <Button onClick={onBack}>Back to commitments</Button>
        </Box>
        {model.error !== null ? (
          <ErrorBanner error={model.error} onRetry={model.reload} />
        ) : (
          <Loading label="Loading commitment" />
        )}
      </Stack>
    );
  }

  const detail = editor.data;
  const editable = detail !== null && 'arr' in detail.commitment ? detail.commitment : null;
  const state = v.lifecycleState;
  const open = state === 'ACTIVE' || state === 'DELIVERED_PENDING_ACCEPTANCE';
  const waivable = state === 'DRAFT' || open;
  const canAct = isEditor && v.canEdit;
  const rowVersion = detail?.commitment.rowVersion ?? v.rowVersion;
  const lifecycle = lifecycleDisplay(state);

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

  const submitDialog = async (): Promise<void> => {
    setShowErrors(true);
    if (dialog === 'waive') {
      if (waiverProblem(reason) !== null) return;
      await run(
        'waiveCommitment',
        { expectedRowVersion: rowVersion, reason: reason.trim() },
        'Commitment waived.',
      );
    } else if (dialog === 'renegotiate') {
      const p = renegotiateProblems(newDate, detail?.commitment.dueDate ?? '', reason);
      if (p.date !== null || p.reason !== null) return;
      await run(
        'renegotiateCommitment',
        { expectedRowVersion: rowVersion, newDueDate: newDate, reason: reason.trim() },
        'Contract date renegotiated. The original date stays in the timeline.',
      );
    }
  };

  const problems =
    dialog === 'renegotiate'
      ? renegotiateProblems(newDate, detail?.commitment.dueDate ?? '', reason)
      : { date: null, reason: dialog === 'waive' ? waiverProblem(reason) : null };

  const step = v.nextStep.action;
  const runStep = (): void => {
    if (step.kind === 'activate') {
      void run('activateCommitment', { expectedRowVersion: rowVersion }, 'Commitment activated.');
    } else if (step.kind === 'renegotiate') setDialog('renegotiate');
  };

  return (
    <Stack space="space.250">
      <Inline space="space.200" alignBlock="start" spread="space-between" shouldWrap>
        <Stack space="space.100">
          <Box>
            <Button onClick={onBack}>Back to commitments</Button>
          </Box>
          <Heading size="large">{`${v.reference} ${v.title}`}</Heading>
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Text>{v.customerName}</Text>
            {v.isSynthetic ? <DemoScenarioTag /> : null}
            {v.status.risk !== null ? <StatusBadge display={v.status.risk} /> : null}
            <LifecycleBadge display={lifecycle} />
          </Inline>
          {v.status.riskNote !== null ? (
            <Text size="small" color="color.text.subtle">
              {v.status.riskNote}
            </Text>
          ) : null}
        </Stack>
        {canAct ? (
          <Inline space="space.100" alignBlock="center" shouldWrap>
            {state === 'DRAFT' ? (
              <Button
                appearance="primary"
                isDisabled={busy}
                onClick={() =>
                  void run(
                    'activateCommitment',
                    { expectedRowVersion: rowVersion },
                    'Commitment activated.',
                  )
                }
              >
                Activate
              </Button>
            ) : null}
            {editable !== null && state !== 'FULFILLED' && state !== 'WAIVED' ? (
              <Button
                isDisabled={busy}
                onClick={() => {
                  onEdit(editable);
                }}
              >
                Edit
              </Button>
            ) : null}
            {open ? (
              <Button isDisabled={busy} onClick={() => void reevaluate()}>
                Re-evaluate
              </Button>
            ) : null}
            {open ? (
              <Button
                isDisabled={busy}
                onClick={() => {
                  setDialog('renegotiate');
                }}
              >
                Renegotiate date
              </Button>
            ) : null}
            {waivable ? (
              <Button
                appearance="warning"
                isDisabled={busy}
                onClick={() => {
                  setDialog('waive');
                }}
              >
                Waive
              </Button>
            ) : null}
            {busy ? <Spinner size="small" label="Working" /> : null}
          </Inline>
        ) : null}
      </Inline>

      {model.error !== null ? (
        <SectionMessage appearance="warning" title="Could not refresh">
          <Text>{retainedNotice(model.loadedAt ?? 'earlier')}</Text>
        </SectionMessage>
      ) : null}
      {notice !== null ? (
        <Box role="status">
          <SectionMessage appearance="information">
            <Text>{notice}</Text>
          </SectionMessage>
        </Box>
      ) : null}
      {actionError !== null && dialog === null ? <ErrorBanner error={actionError} /> : null}

      <Stack space="space.100">
        <Heading size="medium">Promise</Heading>
        {v.delta !== null ? (
          <PromiseDeltaFull geometry={v.delta} labels={v.deltaLabels} sentence={v.sentence} />
        ) : (
          <Text>{v.sentence}</Text>
        )}
        <Inline space="space.300" shouldWrap>
          <Fact label={v.metrics.slackLabel}>
            {v.metrics.slack === null ? (
              <Text color="color.text.subtle">Not available</Text>
            ) : (
              <SlackValue slack={v.metrics.slack} showWords />
            )}
          </Fact>
          {v.canEdit ? (
            <Fact label="ARR">
              <Stack space="space.0">
                <ArrValue cell={v.metrics.arr} />
                {v.metrics.arrNote !== null ? (
                  <Text size="small" color="color.text.subtle">
                    {v.metrics.arrNote}
                  </Text>
                ) : null}
              </Stack>
            </Fact>
          ) : null}
          <Fact label="If missed">
            <Text>{v.metrics.consequence}</Text>
          </Fact>
          {v.metrics.leadTime !== null ? (
            <Fact label="Lead time">
              <Stack space="space.0">
                <Text weight="semibold">{v.metrics.leadTime.figure}</Text>
                <Text size="small" color="color.text.subtle">
                  {v.metrics.leadTime.note}
                </Text>
              </Stack>
            </Fact>
          ) : null}
          <Fact label="Owner">
            <User accountId={v.ownerAccountId} />
          </Fact>
          {v.status.evaluated !== null ? (
            <Fact label="Last evaluated">
              <Text>{v.status.evaluated}</Text>
            </Fact>
          ) : null}
        </Inline>
      </Stack>

      <Box xcss={surface}>
        <Stack space="space.100">
          <Heading size="small">Next step</Heading>
          <Text>{v.nextStep.text}</Text>
          <Inline space="space.100" alignBlock="center" shouldWrap>
            {step.kind === 'open-issue' && step.issueKey !== null ? (
              <JiraIssueLink issueKey={step.issueKey} />
            ) : null}
            {canAct && (step.kind === 'activate' || step.kind === 'renegotiate') ? (
              <Button isDisabled={busy} onClick={runStep}>
                {step.label}
              </Button>
            ) : null}
            {step.kind === 'link-work' && canAct ? (
              <Text size="small" color="color.text.subtle">
                Use “Linked work” below to search Jira and link an epic or issue.
              </Text>
            ) : null}
          </Inline>
        </Stack>
      </Box>

      {v.why !== null ? (
        <Stack space="space.050">
          <Heading size="small">Why this forecast</Heading>
          <Text>{v.why.method}</Text>
          <Text size="small" color="color.text.subtle">
            {`${v.why.source} · ${v.why.evaluated}`}
          </Text>
          {v.why.notUsed !== null ? (
            <Text size="small" color="color.text.subtle">
              {v.why.notUsed}
            </Text>
          ) : null}
        </Stack>
      ) : null}

      <Stack space="space.100">
        <Heading size="medium">Linked Jira work</Heading>
        {v.evidence.length === 0 ? (
          <Text color="color.text.subtle">
            No Jira work is linked, so delivery cannot be forecast.
          </Text>
        ) : (
          <DynamicTable
            caption="Linked Jira work"
            isFixedSize
            head={{
              cells: [
                { key: 'key', content: 'Work item', width: 18 },
                { key: 'role', content: 'Role', width: 14 },
                { key: 'status', content: 'Jira status', width: 22 },
                { key: 'due', content: 'Due date', width: 22 },
                { key: 'version', content: 'Fix version', width: 24 },
              ],
            }}
            rows={v.evidence.map((e) => ({
              key: e.issueKey,
              cells: [
                { key: 'key', content: <JiraIssueLink issueKey={e.issueKey} /> },
                { key: 'role', content: <Text>{e.role}</Text> },
                {
                  key: 'status',
                  content:
                    e.jiraStatus === 'Unavailable' ? (
                      <Text color="color.text.subtle">Unavailable</Text>
                    ) : (
                      <Text>{e.jiraStatus}</Text>
                    ),
                },
                { key: 'due', content: <Text>{e.dueDate}</Text> },
                {
                  key: 'version',
                  content: (
                    <Stack space="space.0">
                      <Text>{e.fixVersion}</Text>
                      {e.fixVersionNote !== null ? (
                        <Text size="small" color="color.text.subtle">
                          {e.fixVersionNote}
                        </Text>
                      ) : null}
                    </Stack>
                  ),
                },
              ],
            }))}
          />
        )}
        {v.evidenceNote !== null ? (
          <Text size="small" color="color.text.subtle">
            {v.evidenceNote}
          </Text>
        ) : null}
        {detail !== null ? (
          <LinkedWork
            commitmentId={id}
            links={detail.links}
            isEditor={canAct}
            locked={!waivable}
            onChanged={() => {
              reloadAll();
              return Promise.resolve();
            }}
          />
        ) : null}
      </Stack>

      <Stack space="space.100">
        <Heading size="medium">Lifecycle</Heading>
        <Tracker tracker={v.lifecycleTracker} />
        <Text>{v.acceptanceText}</Text>
      </Stack>

      <Stack space="space.100">
        <Heading size="medium">Contract</Heading>
        <Inline space="space.300" shouldWrap>
          <Fact label="Contract date">
            <Text>{v.contract.contractDate}</Text>
          </Fact>
          <Fact label="Grace days">
            <Text>{String(v.contract.graceDays)}</Text>
          </Fact>
          <Fact label="Consequence">
            <Text>{v.contract.consequence}</Text>
          </Fact>
        </Inline>
      </Stack>

      {v.related.length > 0 ? (
        <Stack space="space.100">
          <Heading size="medium">{`Other commitments for ${v.customerName}`}</Heading>
          <Stack space="space.100">
            {v.related.map((r) => (
              <Inline key={r.id} space="space.100" alignBlock="center" shouldWrap>
                <Text weight="semibold">{r.reference}</Text>
                {r.risk !== null ? <StatusBadge display={r.risk} /> : null}
                <Text color="color.text.subtle">{r.line}</Text>
              </Inline>
            ))}
          </Stack>
        </Stack>
      ) : null}

      <Stack space="space.100">
        <Heading size="medium">Timeline</Heading>
        {v.timeline.length === 0 ? (
          <Text color="color.text.subtle">No activity yet.</Text>
        ) : (
          <Stack space="space.100">
            {v.timeline.map((e) => (
              <TimelineItem key={e.key} e={e} />
            ))}
          </Stack>
        )}
      </Stack>

      {dialog !== null ? (
        <Modal onClose={closeDialog}>
          <ModalHeader>
            <ModalTitle>
              {dialog === 'renegotiate' ? 'Renegotiate the contract date' : 'Waive this commitment'}
            </ModalTitle>
          </ModalHeader>
          <ModalBody>
            <Stack space="space.150">
              {dialog === 'renegotiate' ? (
                <Box>
                  <Label labelFor="newDate">
                    {`New contract date (now ${v.contract.contractDate}; it stays in the timeline)`}
                  </Label>
                  <DatePicker
                    id="newDate"
                    onChange={(d: string) => {
                      setNewDate(d);
                    }}
                  />
                  {showErrors && problems.date !== null ? (
                    <ErrorMessage>{problems.date}</ErrorMessage>
                  ) : null}
                </Box>
              ) : (
                <Text>
                  Waiving keeps the commitment and its timeline but stops tracking it. This cannot
                  be undone.
                </Text>
              )}
              <Box>
                <Label labelFor="reason">Reason (required)</Label>
                <Textfield
                  id="reason"
                  isInvalid={showErrors && problems.reason !== null}
                  onChange={(e: TextEvent) => {
                    setReason(eventText(e));
                  }}
                />
                {showErrors && problems.reason !== null ? (
                  <ErrorMessage>{problems.reason}</ErrorMessage>
                ) : dialog === 'waive' ? (
                  <HelperMessage>{`At least ${String(WAIVER_REASON_MIN)} characters.`}</HelperMessage>
                ) : null}
              </Box>
              {actionError !== null ? <ErrorBanner error={actionError} /> : null}
            </Stack>
          </ModalBody>
          <ModalFooter>
            <Button onClick={closeDialog}>Cancel</Button>
            <Button
              appearance={dialog === 'waive' ? 'warning' : 'primary'}
              isDisabled={busy}
              onClick={() => void submitDialog()}
            >
              {dialog === 'renegotiate' ? 'Move the date' : 'Waive'}
            </Button>
          </ModalFooter>
        </Modal>
      ) : null}
    </Stack>
  );
}
