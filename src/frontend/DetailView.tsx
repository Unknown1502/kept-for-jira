import {
  Box,
  Button,
  ButtonGroup,
  DatePicker,
  DynamicTable,
  Heading,
  Inline,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  SectionMessage,
  Stack,
  Text,
  Textfield,
  User,
} from '@forge/react';
import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import type { CommitmentDetail } from '../application/ledger-service';
import type { ReevaluationResult } from '../application/reevaluate';
import type { EditorCommitmentView } from '../application/views';
import { callApi } from './api';
import {
  ErrorBanner,
  eventText,
  LifecycleLozenge,
  Loading,
  PageHeader,
  StatusLozenge,
} from './parts';
import type { TextEvent } from './parts';
import { auditLabel, describeAuditChange, formatMoney } from './view-model';

type Dialog = null | 'renegotiate' | 'waive';

interface Props {
  readonly id: string;
  readonly isEditor: boolean;
  readonly currency: string;
  readonly onBack: () => void;
  readonly onEdit: (commitment: EditorCommitmentView) => void;
}

function Row({ label, children }: { label: string; children: ReactNode }): ReactNode {
  return (
    <Inline space="space.200" alignBlock="center">
      <Box>
        <Text weight="bold">{label}</Text>
      </Box>
      {children}
    </Inline>
  );
}

export function DetailView({ id, isEditor, currency, onBack, onEdit }: Props): ReactNode {
  const [detail, setDetail] = useState<CommitmentDetail | null>(null);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [actionError, setActionError] = useState<{ code: string; message: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [newDate, setNewDate] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    const r = await callApi<CommitmentDetail>('getCommitment', { id });
    if (r.ok) setDetail(r.data);
    else setError(r.error);
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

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
      setDialog(null);
      setReason('');
      setNotice(success);
      await load();
    } else {
      setActionError(r.error);
    }
  };

  const reevaluate = async (): Promise<void> => {
    setBusy(true);
    setActionError(null);
    setNotice(null);
    const saved = await callApi<ReevaluationResult>('reevaluateCommitment', { id });
    if (saved.ok) {
      setNotice('Re-evaluated from current Jira data.');
      setBusy(false);
      await load();
      return;
    }
    // Fall back to a read-only preview so the user still sees the truthful status right now.
    const preview = await callApi<{ explanation: string; status: string }>('previewEvaluation', {
      id,
    });
    setBusy(false);
    if (preview.ok) {
      setNotice(`Preview only (not saved): ${preview.data.explanation}`);
    }
    setActionError(saved.error);
  };

  if (error !== null) return <ErrorBanner error={error} onRetry={() => void load()} />;
  if (detail === null) return <Loading label="Loading commitment" />;

  const c = detail.commitment;
  const editorView = isEditor && 'arr' in c ? c : null;
  const open = c.lifecycleState === 'ACTIVE' || c.lifecycleState === 'DELIVERED_PENDING_ACCEPTANCE';
  const waivable = c.lifecycleState === 'DRAFT' || open;

  const historyRows = [...detail.history].reverse().map((h, i) => ({
    key: `${h.at}-${String(i)}`,
    cells: [
      { key: 'at', content: <Text>{h.at.replace('T', ' ').replace(/\.\d+Z$/, ' UTC')}</Text> },
      { key: 'what', content: <Text>{auditLabel(h.type)}</Text> },
      {
        key: 'who',
        content: h.actor.startsWith('system:') ? (
          <Text>Kept (automatic)</Text>
        ) : (
          <User accountId={h.actor} />
        ),
      },
      {
        key: 'detail',
        content: <Text>{describeAuditChange(h.type, h.beforeJson, h.afterJson) ?? ''}</Text>,
      },
    ],
  }));

  return (
    <Stack space="space.200">
      <PageHeader
        title={c.title}
        actions={
          <ButtonGroup>
            <Button onClick={onBack}>Back to ledger</Button>
            {editorView !== null &&
            c.lifecycleState !== 'FULFILLED' &&
            c.lifecycleState !== 'WAIVED' ? (
              <Button
                onClick={() => {
                  onEdit(editorView);
                }}
              >
                Edit
              </Button>
            ) : null}
          </ButtonGroup>
        }
      />
      {notice !== null ? (
        <SectionMessage appearance="information">
          <Text>{notice}</Text>
        </SectionMessage>
      ) : null}
      {actionError !== null ? <ErrorBanner error={actionError} /> : null}

      <Stack space="space.100">
        <Row label="Customer">
          <Text>{c.customerName}</Text>
        </Row>
        <Row label="Status">
          <StatusLozenge status={c.riskStatus} />
        </Row>
        <Row label="State">
          <LifecycleLozenge state={c.lifecycleState} />
        </Row>
        <Row label="Due date">
          <Text>
            {c.dueDate}
            {c.graceDays > 0 ? ` (+${String(c.graceDays)} grace days)` : ''}
          </Text>
        </Row>
        <Row label="Forecast">
          <Text>
            {c.forecastDate ?? 'No forecast yet'}
            {c.slackDays !== null ? ` | slack ${String(c.slackDays)} days` : ''}
          </Text>
        </Row>
        <Row label="Last evaluated">
          <Text>{c.lastEvaluatedAt ?? 'Never'}</Text>
        </Row>
        <Row label="Owner">
          <User accountId={c.ownerAccountId} />
        </Row>
        {c.consequence !== null ? (
          <Row label="If missed">
            <Text>{c.consequence}</Text>
          </Row>
        ) : null}
        {c.unknownReason !== null ? (
          <Row label="Why unknown">
            <Text>{c.unknownReason}</Text>
          </Row>
        ) : null}
        {editorView !== null ? (
          <Stack space="space.100">
            <Row label="ARR">
              <Text>{formatMoney(editorView.arr, currency)}</Text>
            </Row>
            {editorView.sourceRef !== null ? (
              <Row label="Contract">
                <Text>{editorView.sourceRef}</Text>
              </Row>
            ) : null}
            {editorView.description !== null ? (
              <Row label="Notes">
                <Text>{editorView.description}</Text>
              </Row>
            ) : null}
          </Stack>
        ) : null}
      </Stack>

      {detail.explanation !== null ? (
        <Text>
          Reasons:{' '}
          {detail.explanation.reasonCodes.length === 0
            ? 'none recorded'
            : detail.explanation.reasonCodes.join(', ')}
        </Text>
      ) : null}

      <Heading size="medium">Linked work</Heading>
      {detail.links.length === 0 ? (
        <Text>
          No Jira work is linked yet. Linking is added in a later release; until then delivery
          cannot be forecast.
        </Text>
      ) : (
        <Stack space="space.050">
          {detail.links.map((l) => (
            <Text key={l.issueId}>
              {l.issueKey} ({l.role === 'PRIMARY' ? 'primary' : 'supporting'})
            </Text>
          ))}
        </Stack>
      )}

      {isEditor ? (
        <Inline space="space.100">
          <ButtonGroup>
            {c.lifecycleState === 'DRAFT' ? (
              <Button
                appearance="primary"
                isDisabled={busy}
                onClick={() =>
                  void run(
                    'activateCommitment',
                    { expectedRowVersion: c.rowVersion },
                    'Commitment activated.',
                  )
                }
              >
                Activate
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
          </ButtonGroup>
        </Inline>
      ) : null}

      <Heading size="medium">History</Heading>
      {historyRows.length === 0 ? (
        <Text>No history yet.</Text>
      ) : (
        <DynamicTable
          head={{
            cells: [
              { key: 'at', content: 'When' },
              { key: 'what', content: 'What' },
              { key: 'who', content: 'Who' },
              { key: 'detail', content: 'Detail' },
            ],
          }}
          rows={historyRows}
        />
      )}

      {dialog !== null ? (
        <Modal
          onClose={() => {
            setDialog(null);
          }}
        >
          <ModalHeader>
            <ModalTitle>
              {dialog === 'renegotiate' ? 'Renegotiate the due date' : 'Waive this commitment'}
            </ModalTitle>
          </ModalHeader>
          <ModalBody>
            <Stack space="space.150">
              {dialog === 'renegotiate' ? (
                <Stack space="space.050">
                  <Text>New due date (the current date, {c.dueDate}, stays in the history)</Text>
                  <DatePicker
                    id="newDate"
                    defaultValue={newDate}
                    onChange={(v: string) => {
                      setNewDate(v);
                    }}
                  />
                </Stack>
              ) : (
                <Text>
                  Waiving keeps the commitment and its history but stops tracking it. This cannot be
                  undone.
                </Text>
              )}
              <Stack space="space.050">
                <Text>Reason (required)</Text>
                <Textfield
                  id="reason"
                  defaultValue={reason}
                  onChange={(e: TextEvent) => {
                    setReason(eventText(e));
                  }}
                />
              </Stack>
              {actionError !== null ? <ErrorBanner error={actionError} /> : null}
            </Stack>
          </ModalBody>
          <ModalFooter>
            <Button
              onClick={() => {
                setDialog(null);
                setActionError(null);
              }}
            >
              Cancel
            </Button>
            <Button
              appearance={dialog === 'waive' ? 'warning' : 'primary'}
              isDisabled={busy}
              onClick={() =>
                void run(
                  dialog === 'renegotiate' ? 'renegotiateCommitment' : 'waiveCommitment',
                  dialog === 'renegotiate'
                    ? { expectedRowVersion: c.rowVersion, newDueDate: newDate, reason }
                    : { expectedRowVersion: c.rowVersion, reason },
                  dialog === 'renegotiate' ? 'Due date renegotiated.' : 'Commitment waived.',
                )
              }
            >
              {dialog === 'renegotiate' ? 'Move the date' : 'Waive'}
            </Button>
          </ModalFooter>
        </Modal>
      ) : null}
    </Stack>
  );
}
