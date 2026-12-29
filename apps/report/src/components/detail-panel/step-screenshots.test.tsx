import type { ExecutionTask } from '@midscene/core';
import { expect, it } from '@rstest/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { StepScreenshots } from './step-screenshots';

const render = (calls: unknown[]) => {
  const task = {
    type: 'Planning',
    subType: 'Step',
    status: 'finished',
    param: {
      stepId: 7,
      action: 'KeyboardPress',
      images: [{ url: 'history.png', width: 120, height: 240 }],
    },
    uiContext: {
      screenshot: {
        base64: 'current.png',
        capturedAt: new Date(2026, 11, 14, 9, 5, 3, 42).getTime(),
      },
      shotSize: { width: 80, height: 160 },
    },
    output: { calls },
  } as unknown as ExecutionTask;
  return renderToStaticMarkup(<StepScreenshots task={task} />);
};

it('keeps both screenshots for a targetless step without inventing an Echo call', () => {
  const markup = render([]);
  expect(markup).toContain('ReplayBook Screenshot</figcaption>');
  expect(markup).toContain('UI Context / captured at 2026-12-14 09:05:03.042');
  expect(markup).not.toContain('Step 7');
  expect(markup).toContain('history.png');
  expect(markup).toContain('current.png');
  expect(markup).not.toContain('KeyboardPress');
  expect(markup).not.toContain('Echo');
});

it('shows Echo refusals with the reference point only', () => {
  const markup = render([
    {
      field: 'locate',
      model: 'fixture',
      referencePoint: { x: 60, y: 120 },
      response: { status: 'NOT_FOUND', point: null, clientElapsedMs: 45 },
    },
  ]);
  expect(markup).not.toContain('NOT_FOUND');
  expect(markup).not.toContain('45 ms');
  expect(markup.match(/title="locate"/g)).toHaveLength(1);
});
