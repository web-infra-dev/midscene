import type {
  EchoBbox,
  EchoQueryTarget,
  EchoReferenceAnchor,
  ExecutionTask,
} from '@midscene/core';
import { DeferredImage } from '@midscene/visualizer';
import { capturedAtText } from './capture-time';

type Point = { x: number; y: number };
type ImageSize = { width: number; height: number };

interface StepCall {
  field: string;
  referencePoint?: Point;
  query?: EchoQueryTarget;
  references?: EchoReferenceAnchor[];
  targetDesc?: string;
  response?: {
    point: Point | null;
    request?: {
      query?: EchoQueryTarget;
      references?: EchoReferenceAnchor[];
    };
  };
}

interface ResolvedCallAnnotation {
  field: string;
  query?: EchoQueryTarget;
  references: EchoReferenceAnchor[];
}

function resolveCallAnnotations(calls: StepCall[]): ResolvedCallAnnotation[] {
  return calls.map((call) => ({
    field: call.field,
    query: call.query ?? call.response?.request?.query,
    references: call.references ?? call.response?.request?.references ?? [],
  }));
}

function closestEdgeSegment(a: EchoBbox, b: EchoBbox) {
  const bCx = b.x + b.width / 2;
  const bCy = b.y + b.height / 2;
  const x1 = Math.min(Math.max(bCx, a.x), a.x + a.width);
  const y1 = Math.min(Math.max(bCy, a.y), a.y + a.height);
  const x2 = Math.min(Math.max(x1, b.x), b.x + b.width);
  const y2 = Math.min(Math.max(y1, b.y), b.y + b.height);
  return { x1, y1, x2, y2 };
}

function bboxStyle(bbox: EchoBbox, size: ImageSize) {
  return {
    left: `${(100 * bbox.x) / size.width}%`,
    top: `${(100 * bbox.y) / size.height}%`,
    width: `${(100 * bbox.width) / size.width}%`,
    height: `${(100 * bbox.height) / size.height}%`,
  };
}

function badgeClassName(
  bbox: EchoBbox,
  size: ImageSize,
  preferBelow: boolean,
): string {
  const nearTop = bbox.y / size.height < 0.08;
  const nearBottom = (bbox.y + bbox.height) / size.height > 0.92;
  const placeBelow = nearTop || (preferBelow && !nearBottom);
  const placeRight = bbox.x / size.width > 0.7;
  return [
    'echo-bbox-badge',
    placeBelow ? 'is-below' : '',
    placeRight ? 'is-right' : '',
  ]
    .filter(Boolean)
    .join(' ');
}

function renderPointImage(
  name: string,
  url: string | undefined,
  size: ImageSize | undefined,
  calls: StepCall[],
  points: Array<Point | null | undefined>,
) {
  if (!url) {
    return 'No frame';
  }
  return (
    <div className="step-image">
      <DeferredImage src={url} alt={name} />
      {size &&
        points.map(
          (point, index) =>
            point && (
              <span
                key={calls[index].field}
                className="step-point"
                title={calls[index].field}
                style={{
                  left: `${(100 * point.x) / size.width}%`,
                  top: `${(100 * point.y) / size.height}%`,
                }}
              />
            ),
        )}
    </div>
  );
}

function renderEchoAnnotation(
  url: string | undefined,
  size: ImageSize | undefined,
  annotations: ResolvedCallAnnotation[],
) {
  if (!url) {
    return 'No frame';
  }

  const multiTarget = annotations.length > 1;
  const connectors =
    size &&
    annotations.flatMap(({ field, query, references }) =>
      query
        ? references.map((ref, refIndex) => ({
            key: `${field}-line-${refIndex}`,
            ...closestEdgeSegment(query.bbox, ref.bbox),
          }))
        : [],
    );

  const legendItems = annotations.flatMap(({ field, query, references }) => {
    const prefix = multiTarget ? `${field}: ` : '';
    const items: Array<{ key: string; kind: 'query' | 'ref'; text: string }> =
      [];
    if (query) {
      items.push({
        key: `${field}-query`,
        kind: 'query',
        text: `${prefix}Target · ${query.control_type}`,
      });
    }
    references.forEach((ref, refIndex) => {
      items.push({
        key: `${field}-ref-${refIndex}`,
        kind: 'ref',
        text: `${prefix}R${refIndex + 1} · ${ref.control_type} (${ref.target_is.join(', ')})`,
      });
    });
    return items;
  });

  return (
    <>
      <div className="step-image echo-annotation-image">
        <DeferredImage src={url} alt="Echo Annotation" />
        {size && connectors && connectors.length > 0 && (
          <svg
            className="echo-annotation-lines"
            viewBox={`0 0 ${size.width} ${size.height}`}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {connectors.map(({ key, x1, y1, x2, y2 }) =>
              x1 === x2 && y1 === y2 ? null : (
                <line
                  key={key}
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  vectorEffect="non-scaling-stroke"
                />
              ),
            )}
          </svg>
        )}
        {size &&
          annotations.map(({ field, query, references }) => {
            const hasRefDirectlyAbove = Boolean(
              query &&
                references.some(
                  (ref) =>
                    ref.bbox.y + ref.bbox.height <= query.bbox.y &&
                    query.bbox.y - (ref.bbox.y + ref.bbox.height) < 32,
                ),
            );
            const prefix = multiTarget ? `${field}: ` : '';

            return (
              <div key={field} className="echo-annotation-group">
                {references.map((ref, refIndex) => {
                  const refAboveQuery = Boolean(
                    query && ref.bbox.y + ref.bbox.height <= query.bbox.y,
                  );
                  const refLabel = `${prefix}R${refIndex + 1} · ${ref.control_type}`;
                  return (
                    <div
                      key={`${field}-ref-${refIndex}`}
                      className="echo-bbox echo-bbox-ref"
                      title={`${refLabel} (${ref.target_is.join(', ')})`}
                      style={bboxStyle(ref.bbox, size)}
                    >
                      <em
                        className={badgeClassName(
                          ref.bbox,
                          size,
                          !refAboveQuery,
                        )}
                      >
                        {refLabel}
                      </em>
                    </div>
                  );
                })}
                {query && (
                  <div
                    className="echo-bbox echo-bbox-query"
                    title={`${field} (${query.control_type})`}
                    style={bboxStyle(query.bbox, size)}
                  >
                    <em
                      className={badgeClassName(
                        query.bbox,
                        size,
                        hasRefDirectlyAbove,
                      )}
                    >
                      {`${prefix}${query.control_type}`}
                    </em>
                  </div>
                )}
              </div>
            );
          })}
      </div>
      {legendItems.length > 0 && (
        <div className="echo-annotation-legend">
          {legendItems.map((item) => (
            <span key={item.key} className={`echo-chip echo-chip-${item.kind}`}>
              {item.text}
            </span>
          ))}
        </div>
      )}
    </>
  );
}

export function StepFrames({ task }: { task: ExecutionTask }) {
  const calls: StepCall[] = task.output?.calls ?? [];
  const reference = task.param?.images?.[0];
  const current = task.uiContext;
  const currentTimestamp = capturedAtText(current?.screenshot?.capturedAt);
  const annotations = resolveCallAnnotations(calls);
  const hasEchoCalls = calls.length > 0;

  return (
    <div className="step-comparison scrollable">
      <div className="step-images">
        <figure>
          <figcaption>ReplayBook Frame</figcaption>
          {renderPointImage(
            'ReplayBook Frame',
            reference?.url,
            reference,
            calls,
            calls.map((call) => call.referencePoint),
          )}
        </figure>
        {hasEchoCalls && (
          <figure>
            <figcaption>Echo Annotation</figcaption>
            {renderEchoAnnotation(reference?.url, reference, annotations)}
          </figure>
        )}
        <figure>
          <figcaption>
            UI Context
            {currentTimestamp && ` / ${currentTimestamp}`}
          </figcaption>
          {renderPointImage(
            'UI Context',
            current?.screenshot?.base64,
            current?.shotSize,
            calls,
            calls.map((call) => call.response?.point),
          )}
        </figure>
      </div>
    </div>
  );
}
