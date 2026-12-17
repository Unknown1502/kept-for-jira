import type { CSSProperties, ReactNode } from 'react';

import type { DeltaGeometry, LabelRows, LabelWidth } from '../application/presentation/delta';
import { labelPieces, monthHeader } from './delta-view';
import type { LabelPiece } from './delta-view';
import { Track } from './Timeline';

/** [tier, most month labels, narrowest month cell as % of the track]; shown by container width. */
const VARIANTS: readonly [LabelWidth, number, number][] = [
  ['narrow', 3, 12],
  ['medium', 5, 7],
  ['wide', 6, 5],
  ['xwide', 7, 4],
];

function Row({ pieces, cls }: { pieces: readonly LabelPiece[]; cls: string }): ReactNode {
  if (pieces.length === 0) return null;
  return (
    <div className={`pd-row ${cls}`}>
      {pieces.map((p) => {
        const style: CSSProperties = { width: `${String(p.widthPct)}%` };
        return p.kind === 'space' ? (
          <span key={p.key} style={style} />
        ) : (
          <span key={p.key} style={style}>
            {p.text}
          </span>
        );
      })}
    </div>
  );
}

/**
 * The full Promise Delta on the commitment page: label rows placed by the presentation layer for
 * four track widths (one is shown, chosen by the container's width), the calendar axis and, under
 * it, any fact whose label did not fit, written out. The picture is decorative; the sentence is
 * printed beside it by the page.
 */
export function PromiseDeltaFull({
  geometry,
  labels,
}: {
  geometry: DeltaGeometry;
  labels: Readonly<Record<LabelWidth, LabelRows>> | null;
}): ReactNode {
  if (labels === null) {
    return (
      <div className="pd">
        <Track geometry={geometry} size="full" />
      </div>
    );
  }
  return (
    <div className="pd">
      {VARIANTS.map(([width, monthLabels, minPct]) => (
        <div key={width} className={`pd-v pd-${width}`} aria-hidden="true">
          <Row pieces={labelPieces(labels[width].above)} cls="pd-above" />
          <Track geometry={geometry} size="full" />
          <Row pieces={labelPieces(labels[width].below)} cls="pd-below" />
          <Row pieces={monthHeader(geometry.axis.months, monthLabels, minPct)} cls="pd-axis" />
        </div>
      ))}
      {VARIANTS.map(([width]) =>
        labels[width].droppedText.length > 0 ? (
          <p key={width} className={`muted sm pd-v pd-${width}`}>
            {`Marked on the calendar without a label: ${labels[width].droppedText.join('; ')}.`}
          </p>
        ) : null,
      )}
    </div>
  );
}
