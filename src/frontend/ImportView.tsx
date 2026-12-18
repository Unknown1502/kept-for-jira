import { useState } from 'react';
import type { ReactNode } from 'react';

import type { ImportResult, ImportReview, RowResult } from '../application/csv-import';
import { callApi } from './api';
import { downloadText } from './download';
import {
  canCommit,
  choicesFromReview,
  columnOptions,
  commitLabel,
  decodePickedFile,
  IMPORT_COLUMNS,
  IMPORT_TEMPLATE_FILENAME,
  importTemplateCsv,
  mappingPayload,
  pasteProblem,
  resultSummary,
  reviewHeadline,
  ROW_RESULT,
} from './import-view';
import type { ColumnChoice } from './import-view';
import { Banner, Btn, ErrorBanner, Field, PageHeader, valueOf } from './ui';

type Step = 'paste' | 'review' | 'done';

const ROW_TONE: Readonly<Record<RowResult, string>> = {
  READY: 'risk-ON_TRACK',
  INCOMPLETE: 'risk-WATCH',
  INVALID: 'risk-BREACHED',
};

function ResultMark({ result }: { result: RowResult }): ReactNode {
  return <span className={`pill ${ROW_TONE[result]}`}>{ROW_RESULT[result].label}</span>;
}

/** Reads the chosen file as a data URL so the one tested decoder (base64 + UTF-8) handles it. */
function readFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(typeof reader.result === 'string' ? reader.result : '');
    };
    reader.onerror = () => {
      reject(new Error('read failed'));
    };
    reader.readAsDataURL(file);
  });
}

/**
 * CSV import in three steps: choose a file or paste, review with column mapping, done. The server
 * re-reads and re-checks everything on confirm and creates Drafts only; this screen never
 * evaluates a status or an ARR value.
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
  const [fileName, setFileName] = useState<string | null>(null);
  const [fileProblem, setFileProblem] = useState<string | null>(null);
  // Remounts the file input so the same file can be chosen again after "Remove file".
  const [pickKey, setPickKey] = useState(0);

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

  const onFile = async (file: File | undefined): Promise<void> => {
    if (file === undefined) return;
    let data: string;
    try {
      data = await readFile(file);
    } catch {
      setFileProblem('That file could not be read. Try exporting it again.');
      return;
    }
    const read = decodePickedFile({ name: file.name, size: file.size, type: file.type, data });
    if (!read.ok) {
      setFileProblem(read.message);
      setPickKey((n) => n + 1);
      return;
    }
    setFileProblem(null);
    setProblem(null);
    setText(read.text);
    setFileName(file.name);
  };

  const clearFile = (): void => {
    setFileName(null);
    setFileProblem(null);
    setText('');
    setPickKey((n) => n + 1);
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
    <div className="stack-lg form-narrow">
      <PageHeader
        title="Import commitments from CSV"
        subtitle="Every row becomes a Draft. Nothing is active, forecast or notified until you activate it."
      />
      {failure !== null ? <ErrorBanner error={failure} /> : null}

      {step === 'paste' ? (
        <section className="card">
          <div className="card-b">
            <div className="stack">
              <Field
                id="import-file"
                label="CSV file"
                error={fileProblem}
                help="A .csv file up to 512 KB. Its first row must be the column headings."
              >
                <input
                  key={pickKey}
                  id="import-file"
                  className="input"
                  type="file"
                  accept=".csv,text/csv"
                  onChange={(e) => {
                    void onFile(e.target.files?.[0]);
                  }}
                />
              </Field>
              {fileName !== null ? (
                <div className="row" role="status">
                  <b>{`Using the file ${fileName}.`}</b>
                  <Btn kind="subtle" onClick={clearFile}>
                    Remove file
                  </Btn>
                </div>
              ) : null}
              <Field
                id="import-text"
                label="Or paste the CSV text"
                error={problem}
                help="Dates as YYYY-MM-DD. ARR in whole dollars. A blank ARR imports as “Not set”, never as zero."
              >
                <textarea
                  id="import-text"
                  className="textarea"
                  value={text}
                  aria-invalid={problem !== null}
                  placeholder={
                    'Customer,Promise,Contract date,ARR (USD)\nCustomer name,What was promised,2027-03-31,100000'
                  }
                  onChange={(e) => {
                    setFileName(null);
                    setText(valueOf(e));
                  }}
                />
              </Field>
              <div className="row">
                <Btn
                  onClick={() => {
                    downloadText(IMPORT_TEMPLATE_FILENAME, importTemplateCsv());
                  }}
                >
                  Download template
                </Btn>
                <span className="muted sm">{`Headings only: ${importTemplateCsv().trim()}`}</span>
              </div>
              <div className="row">
                <Btn kind="primary" disabled={busy} onClick={start}>
                  {busy ? 'Reading...' : 'Review rows'}
                </Btn>
                <Btn onClick={onClose}>Cancel</Btn>
              </div>
            </div>
          </div>
        </section>
      ) : null}

      {step === 'review' && review !== null ? (
        <div className="stack">
          <p role="status">
            <b>{reviewHeadline(review.counts)}</b>
          </p>
          {review.headerIssues.length > 0 ? (
            <Banner appearance="info" title="About the column headings">
              <ul className="plain-list">
                {review.headerIssues.map((h) => (
                  <li key={h.message}>{h.message}</li>
                ))}
              </ul>
            </Banner>
          ) : null}
          {review.missingRequired.length > 0 ? (
            <Banner appearance="warning" title="Map the required columns">
              {`Choose a column for ${review.missingRequired.join(', ')} before importing.`}
            </Banner>
          ) : null}
          <section className="card">
            <div className="card-h">
              <h2>Columns</h2>
            </div>
            <div className="card-b">
              <div className="form-grid">
                {IMPORT_COLUMNS.map((c) => {
                  const options = columnOptions(review.headers);
                  return (
                    <Field
                      key={c.field}
                      id={`map-${c.field}`}
                      label={c.required ? `${c.label} (required)` : c.label}
                    >
                      <select
                        id={`map-${c.field}`}
                        className="select"
                        value={choice[c.field] ?? ''}
                        onChange={(e) => {
                          setChoice((prev) => ({ ...prev, [c.field]: valueOf(e) }));
                        }}
                      >
                        {options.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </Field>
                  );
                })}
              </div>
              <div className="mt">
                <Btn
                  disabled={busy}
                  onClick={() => {
                    void runReview(mappingPayload(choice));
                  }}
                >
                  Re-check rows with these columns
                </Btn>
              </div>
            </div>
          </section>

          <h2>Rows</h2>
          <div className="tbl-wrap">
            <table className="tbl reflow">
              <caption className="sr-only">Rows read from the CSV</caption>
              <thead>
                <tr>
                  <th scope="col">Row</th>
                  <th scope="col">Customer</th>
                  <th scope="col">Promise</th>
                  <th scope="col">Contract date</th>
                  <th scope="col">Result</th>
                  <th scope="col">What to know</th>
                </tr>
              </thead>
              <tbody>
                {review.rows.map((r) => (
                  <tr key={r.row}>
                    <td data-label="Row">{String(r.row)}</td>
                    <td data-label="Customer">
                      {r.customerName === '' ? 'No customer' : r.customerName}
                    </td>
                    <td data-label="Promise">{r.title === '' ? 'No promise text' : r.title}</td>
                    <td data-label="Contract date">{r.dueDate === '' ? 'Not given' : r.dueDate}</td>
                    <td data-label="Result">
                      <ResultMark result={r.result} />
                    </td>
                    <td data-label="What to know">
                      {r.messages.map((m) => (
                        <div key={m} className="sm">
                          {m}
                        </div>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="row">
            <Btn
              kind="primary"
              disabled={busy || !canCommit(review)}
              onClick={() => void confirm()}
            >
              {busy ? 'Importing...' : commitLabel(review)}
            </Btn>
            <Btn
              onClick={() => {
                setStep('paste');
                setChoice({});
              }}
            >
              Back
            </Btn>
            <Btn onClick={onClose}>Cancel</Btn>
          </div>
          {!canCommit(review) && review.missingRequired.length === 0 ? (
            <p className="muted sm">
              No row can be imported yet. Fix the rows marked Skipped in the spreadsheet and load
              the file again.
            </p>
          ) : null}
        </div>
      ) : null}

      {step === 'done' && result !== null ? (
        <div className="stack">
          <Banner appearance="success" title="Import finished">
            {resultSummary(result)}
          </Banner>
          <div>
            <Btn kind="primary" onClick={onClose}>
              View commitments
            </Btn>
          </div>
        </div>
      ) : null}
    </div>
  );
}
