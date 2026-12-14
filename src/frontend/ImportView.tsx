import {
  Box,
  Button,
  DynamicTable,
  ErrorMessage,
  Heading,
  HelperMessage,
  Icon,
  Inline,
  Label,
  Lozenge,
  SectionMessage,
  Select,
  Stack,
  Text,
  TextArea,
} from '@forge/react';
import type { IconProps } from '@forge/react';
import { useState } from 'react';
import type { ReactNode } from 'react';

import type { ImportResult, ImportReview } from '../application/csv-import';
import { callApi } from './api';
import {
  canCommit,
  choicesFromReview,
  columnOptions,
  commitLabel,
  IMPORT_COLUMNS,
  mappingPayload,
  pasteProblem,
  resultSummary,
  reviewHeadline,
  ROW_RESULT,
} from './import-view';
import type { ColumnChoice } from './import-view';
import { ErrorBanner, eventText } from './parts';
import type { TextEvent } from './parts';

type Step = 'paste' | 'review' | 'done';

/**
 * CSV import in three steps (paste, review with column mapping, done). UI Kit has no file picker,
 * so the CSV text is pasted. The server re-reads and re-checks everything on confirm and creates
 * Drafts only; ARR and the rest are never evaluated here.
 */
export function ImportView({ onClose }: { onClose: () => void }): ReactNode {
  const [step, setStep] = useState<Step>('paste');
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [review, setReview] = useState<ImportReview | null>(null);
  const [choice, setChoice] = useState<ColumnChoice>({});
  const [result, setResult] = useState<ImportResult | null>(null);
  const [failure, setFailure] = useState<{ code: string; message: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const runReview = async (mapping: Record<string, number | null>): Promise<void> => {
    setBusy(true);
    setFailure(null);
    const r = await callApi<ImportReview>('previewImport', { text, mapping });
    setBusy(false);
    if (!r.ok) {
      setFailure(r.error);
      return;
    }
    setReview(r.data);
    setChoice((c) => (Object.keys(c).length === 0 ? choicesFromReview(r.data.mapping) : c));
    setStep('review');
  };

  const start = (): void => {
    const p = pasteProblem(text);
    setProblem(p);
    if (p === null) void runReview({});
  };

  const confirm = async (): Promise<void> => {
    setBusy(true);
    setFailure(null);
    const r = await callApi<ImportResult>('commitImport', {
      text,
      mapping: mappingPayload(choice),
    });
    setBusy(false);
    if (r.ok) {
      setResult(r.data);
      setStep('done');
    } else setFailure(r.error);
  };

  return (
    <Stack space="space.200">
      <Heading size="large">Import commitments from CSV</Heading>
      {failure !== null ? <ErrorBanner error={failure} /> : null}

      {step === 'paste' ? (
        <Stack space="space.150">
          <Text>
            Export your promises from a spreadsheet as CSV and paste the text here, with the header
            row. Every row becomes a Draft; nothing is active until you activate it.
          </Text>
          <Box>
            <Label labelFor="import-text">CSV text</Label>
            <TextArea
              id="import-text"
              isInvalid={problem !== null}
              placeholder={
                'Customer,Promise,Contract date,ARR (USD)\nAcme,SSO for all tenants,2027-03-31,240000'
              }
              onChange={(e: TextEvent) => {
                setText(eventText(e));
              }}
            />
            {problem !== null ? <ErrorMessage>{problem}</ErrorMessage> : null}
            <HelperMessage>
              Dates as YYYY-MM-DD. ARR in whole dollars. A blank ARR imports as “Not set”, never as
              zero.
            </HelperMessage>
          </Box>
          <Inline space="space.100">
            <Button appearance="primary" isDisabled={busy} onClick={start}>
              {busy ? 'Reading…' : 'Review rows'}
            </Button>
            <Button onClick={onClose}>Cancel</Button>
          </Inline>
        </Stack>
      ) : null}

      {step === 'review' && review !== null ? (
        <Stack space="space.150">
          <Box role="status">
            <Text weight="semibold">{reviewHeadline(review.counts)}</Text>
          </Box>
          {review.missingRequired.length > 0 ? (
            <SectionMessage appearance="warning" title="Map the required columns">
              <Text>Choose a column for {review.missingRequired.join(', ')} before importing.</Text>
            </SectionMessage>
          ) : null}

          <Heading size="small">Columns</Heading>
          <Inline space="space.150" shouldWrap>
            {IMPORT_COLUMNS.map((c) => {
              const options = columnOptions(review.headers);
              return (
                <Box key={c.field}>
                  <Label labelFor={`map-${c.field}`}>
                    {c.required ? `${c.label} (required)` : c.label}
                  </Label>
                  <Select
                    inputId={`map-${c.field}`}
                    options={options}
                    value={options.find((o) => o.value === (choice[c.field] ?? '')) ?? options[0]}
                    onChange={(o: { value: string } | null) => {
                      setChoice((prev) => ({ ...prev, [c.field]: o?.value ?? '' }));
                    }}
                  />
                </Box>
              );
            })}
          </Inline>
          <Box>
            <Button
              isDisabled={busy}
              onClick={() => {
                void runReview(mappingPayload(choice));
              }}
            >
              Re-check rows with these columns
            </Button>
          </Box>

          <Heading size="small">Rows</Heading>
          <DynamicTable
            caption="Rows read from the CSV"
            isFixedSize
            head={{
              cells: [
                { key: 'row', content: 'Row', width: 6 },
                { key: 'customer', content: 'Customer', width: 18 },
                { key: 'title', content: 'Promise', width: 24 },
                { key: 'date', content: 'Contract date', width: 14 },
                { key: 'result', content: 'Result', width: 12 },
                { key: 'notes', content: 'What to know', width: 26 },
              ],
            }}
            rows={review.rows.map((r) => ({
              key: String(r.row),
              cells: [
                { key: 'row', content: <Text>{String(r.row)}</Text> },
                { key: 'customer', content: <Text>{r.customerName}</Text> },
                { key: 'title', content: <Text>{r.title}</Text> },
                { key: 'date', content: <Text>{r.dueDate === '' ? '—' : r.dueDate}</Text> },
                {
                  key: 'result',
                  content: (
                    <Inline space="space.050" alignBlock="center">
                      <Icon
                        glyph={ROW_RESULT[r.result].glyph as IconProps['glyph']}
                        label=""
                        size="small"
                      />
                      <Lozenge appearance={ROW_RESULT[r.result].appearance}>
                        {ROW_RESULT[r.result].label}
                      </Lozenge>
                    </Inline>
                  ),
                },
                {
                  key: 'notes',
                  content: (
                    <Stack space="space.0">
                      {r.messages.map((m) => (
                        <Text key={m} size="small">
                          {m}
                        </Text>
                      ))}
                    </Stack>
                  ),
                },
              ],
            }))}
          />

          <Inline space="space.100" shouldWrap>
            <Button
              appearance="primary"
              isDisabled={busy || !canCommit(review)}
              onClick={() => void confirm()}
            >
              {busy ? 'Importing…' : commitLabel(review)}
            </Button>
            <Button
              onClick={() => {
                setStep('paste');
                setChoice({});
              }}
            >
              Back
            </Button>
            <Button onClick={onClose}>Cancel</Button>
          </Inline>
          {!canCommit(review) && review.missingRequired.length === 0 ? (
            <Text size="small" color="color.text.subtle">
              No row can be imported yet. Fix the rows marked Skipped in the spreadsheet and paste
              the text again.
            </Text>
          ) : null}
        </Stack>
      ) : null}

      {step === 'done' && result !== null ? (
        <Stack space="space.150">
          <SectionMessage appearance="success" title="Import finished">
            <Text>{resultSummary(result)}</Text>
          </SectionMessage>
          <Box>
            <Button appearance="primary" onClick={onClose}>
              View commitments
            </Button>
          </Box>
        </Stack>
      ) : null}
    </Stack>
  );
}
