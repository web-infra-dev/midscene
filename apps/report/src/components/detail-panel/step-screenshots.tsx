import type { ExecutionTask } from '@midscene/core';
import { capturedAtText } from './capture-time';

type Point = { x: number; y: number };
interface StepCall {
  field: string;
  referencePoint: Point;
  response: { point: Point | null };
}

export function StepScreenshots({ task }: { task: ExecutionTask }) {
  const calls: StepCall[] = task.output?.calls ?? [];
  const reference = task.param?.images?.[0];
  const current = task.uiContext;
  return (
    <div className="step-comparison scrollable">
      <div className="step-images">
        {[
          {
            name: 'ReplayBook Screenshot',
            url: reference?.url,
            size: reference,
            points: calls.map((call) => call.referencePoint),
          },
          {
            name: 'UI Context',
            timestamp: capturedAtText(current?.screenshot?.capturedAt),
            url: current?.screenshot?.base64,
            size: current?.shotSize,
            points: calls.map((call) => call.response.point),
          },
        ].map(({ name, url, size, points, timestamp }) => (
          <figure key={name}>
            <figcaption>
              {name}
              {timestamp && ` / ${timestamp}`}
            </figcaption>
            {url ? (
              <div className="step-image">
                <img src={url} alt={name} />
                {size &&
                  points.map(
                    (point, index) =>
                      point && (
                        <span
                          key={calls[index].field}
                          title={calls[index].field}
                          style={{
                            left: `${(100 * point.x) / size.width}%`,
                            top: `${(100 * point.y) / size.height}%`,
                          }}
                        />
                      ),
                  )}
              </div>
            ) : (
              'No screenshot'
            )}
          </figure>
        ))}
      </div>
    </div>
  );
}
