import { Box, Inline, Stack, Text, xcss } from '@forge/react';
import type { ReactNode } from 'react';

import type {
  DeltaGeometry,
  LabelRows,
  LabelWidth,
  MarkerKind,
} from '../application/presentation/delta';
import { labelPieces, trackPieces } from './delta-view';
import type { LabelPiece } from './delta-view';
import { fullWidth, onlyMedium, onlyNarrow, onlyWide } from './layout';

export type DeltaSize = 'mini' | 'row' | 'full';

const BAR_HEIGHT: Readonly<Record<DeltaSize, string>> = { mini: '6px', row: '6px', full: '8px' };
const MARK_HEIGHT: Readonly<Record<DeltaSize, string>> = {
  mini: '14px',
  row: '16px',
  full: '24px',
};

/** Marker colours: the promise is the darkest mark; context marks (today, previous) are dashed. */
const MARKER_TOKEN: Readonly<Record<MarkerKind, string | null>> = {
  stake: 'color.text',
  forecast: null, // the risk colour of the bar
  delivered: 'color.icon.success',
  previous: 'color.border.bold',
  today: 'color.border.bold',
  threshold: 'color.icon.danger',
};
const DASHED: ReadonlySet<MarkerKind> = new Set(['previous', 'today', 'threshold']);

const lineStyle = (widthPct: number): ReturnType<typeof xcss> =>
  xcss({ width: `${String(widthPct)}%`, height: '2px', backgroundColor: 'color.border' });

/**
 * The Promise Delta track: the promise (stake), the forecast or delivery, the slack bar between
 * them, and today. Drawn with Box/Inline percentage widths only. The picture is decorative; the
 * same facts are always written next to it (`name` / the slack text), so it is hidden from
 * assistive technology rather than given a second, competing description.
 */
export function DeltaTrack({
  geometry,
  size,
}: {
  geometry: DeltaGeometry;
  size: DeltaSize;
}): ReactNode {
  const barToken = geometry.bar?.token ?? 'color.border.bold';
  return (
    <Box role="presentation" xcss={fullWidth}>
      <Inline space="space.0" alignBlock="center">
        {trackPieces(geometry).map((p) => {
          if (p.kind === 'marker') {
            const token = MARKER_TOKEN[p.marker] ?? barToken;
            return (
              <Box
                key={p.key}
                xcss={xcss(
                  DASHED.has(p.marker)
                    ? {
                        width: '2px',
                        minWidth: '2px',
                        height: MARK_HEIGHT[size],
                        borderLeftWidth: 'border.width.selected',
                        borderLeftStyle: 'dashed',
                        borderLeftColor: token,
                      }
                    : {
                        width: '2px',
                        minWidth: '2px',
                        height: MARK_HEIGHT[size],
                        backgroundColor: token,
                      },
                )}
              />
            );
          }
          if (p.kind === 'bar') {
            return (
              <Box
                key={p.key}
                xcss={xcss(
                  p.dashed
                    ? {
                        width: `${String(p.widthPct)}%`,
                        height: '2px',
                        borderTopWidth: 'border.width.selected',
                        borderTopStyle: 'dashed',
                        borderTopColor: p.token,
                      }
                    : {
                        width: `${String(p.widthPct)}%`,
                        height: BAR_HEIGHT[size],
                        backgroundColor: p.token,
                        borderRadius: 'border.radius',
                      },
                )}
              />
            );
          }
          return <Box key={p.key} xcss={lineStyle(p.widthPct)} />;
        })}
      </Inline>
    </Box>
  );
}

function LabelRow({ pieces }: { pieces: readonly LabelPiece[] }): ReactNode {
  if (pieces.length === 0) return null;
  return (
    <Box xcss={fullWidth}>
      <Inline space="space.0" alignBlock="end">
        {pieces.map((p) =>
          p.kind === 'space' ? (
            <Box key={p.key} xcss={xcss({ width: `${String(p.widthPct)}%` })} />
          ) : (
            <Box key={p.key} xcss={xcss({ width: `${String(p.widthPct)}%`, textAlign: 'center' })}>
              <Text size="small" color="color.text.subtle">
                {p.text}
              </Text>
            </Box>
          ),
        )}
      </Inline>
    </Box>
  );
}

const VARIANTS: readonly [LabelWidth, ReturnType<typeof xcss>][] = [
  ['narrow', onlyNarrow],
  ['medium', onlyMedium],
  ['wide', onlyWide],
];

/**
 * The full delta on the commitment page: label rows placed by the presentation layer at 300, 600
 * and 900 px, shown by breakpoint. A label that did not fit is dropped from the picture, never
 * pushed outside it; its fact stays in the sentence underneath, which is always shown.
 */
export function PromiseDeltaFull({
  geometry,
  labels,
  sentence,
}: {
  geometry: DeltaGeometry;
  labels: Readonly<Record<LabelWidth, LabelRows>> | null;
  sentence: string;
}): ReactNode {
  return (
    <Stack space="space.100">
      {labels === null ? (
        <DeltaTrack geometry={geometry} size="full" />
      ) : (
        VARIANTS.map(([width, style]) => (
          <Box key={width} xcss={style}>
            <Stack space="space.050">
              <LabelRow pieces={labelPieces(labels[width].above)} />
              <DeltaTrack geometry={geometry} size="full" />
              <LabelRow pieces={labelPieces(labels[width].below)} />
            </Stack>
          </Box>
        ))
      )}
      <Text>{sentence}</Text>
    </Stack>
  );
}
