import type { ExecutionTask } from '@midscene/core';
import { expect, it } from '@rstest/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { StepFrames } from './step-frames';

const render = (calls: unknown[]) => {
  const task = {
    type: 'Planning',
    subType: 'Step',
    status: 'finished',
    param: {
      stepId: 7,
      action: 'KeyboardPress',
      images: [{ url: 'history.png', width: 200, height: 160 }],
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
  return renderToStaticMarkup(<StepFrames task={task} />);
};

it('keeps two frames for a targetless step without inventing an Echo call', () => {
  const markup = render([]);
  const captions = [...markup.matchAll(/<figcaption>(.*?)<\/figcaption>/g)].map(
    (match) => match[1],
  );
  expect(captions).toEqual([
    'ReplayBook Frame',
    'UI Context / captured at 2026-12-14 09:05:03.042',
  ]);
  expect(markup).not.toContain('Step 7');
  expect(markup).toContain('history.png');
  expect(markup).toContain('current.png');
  expect(markup).not.toContain('KeyboardPress');
  expect(markup).not.toContain('Echo Annotation');
});

it('renders three frames in order with Echo query and reference annotations when Echo is called', () => {
  const markup = render([
    {
      field: 'locate',
      model: 'fixture',
      referencePoint: { x: 48, y: 110 },
      query: {
        bbox: { x: 40, y: 102, width: 16, height: 16 },
        control_type: 'checkbox',
      },
      references: [
        {
          bbox: { x: 64, y: 98, width: 96, height: 24 },
          control_type: 'text',
          target_is: ['same_row', 'left_of'],
        },
      ],
      response: { status: 'NOT_FOUND', point: null, clientElapsedMs: 45 },
    },
  ]);

  const captions = [...markup.matchAll(/<figcaption>(.*?)<\/figcaption>/g)].map(
    (match) => match[1],
  );
  expect(captions).toEqual([
    'ReplayBook Frame',
    'Echo Annotation',
    'UI Context / captured at 2026-12-14 09:05:03.042',
  ]);
  expect(markup).toContain('Target · checkbox');
  expect(markup).toContain('R1 · text (same_row, left_of)');
  expect(markup).toContain('echo-annotation-lines');
  expect(markup).not.toContain('NOT_FOUND');
  expect(markup).not.toContain('45 ms');
  // Only ReplayBook Frame renders the point dot when Echo returns NOT_FOUND.
  expect(markup.match(/title="locate"/g)).toHaveLength(1);
});

it('falls back to response.request references and prefixes field names for multi-target Echo steps', () => {
  const markup = render([
    {
      field: 'from',
      referencePoint: { x: 30, y: 60 },
      query: {
        bbox: { x: 20, y: 50, width: 20, height: 20 },
        control_type: 'slider',
      },
      response: {
        status: 'MATCH',
        point: { x: 32, y: 60 },
        request: {
          references: [
            {
              bbox: { x: 60, y: 50, width: 50, height: 20 },
              control_type: 'text',
              target_is: ['same_row', 'left_of'],
            },
          ],
        },
      },
    },
    {
      field: 'to',
      referencePoint: { x: 150, y: 60 },
      query: {
        bbox: { x: 140, y: 50, width: 20, height: 20 },
        control_type: 'icon',
      },
      references: [],
      response: {
        status: 'MATCH',
        point: { x: 64, y: 60 },
      },
    },
  ]);

  expect(markup).toContain('from: Target · slider');
  expect(markup).toContain('from: R1 · text (same_row, left_of)');
  expect(markup).toContain('to: Target · icon');
  // Both ReplayBook Frame and UI Context render point dots for `from` and `to`.
  expect(markup.match(/title="from"/g)).toHaveLength(2);
  expect(markup.match(/title="to"/g)).toHaveLength(2);
});

it('uses DeferredImage so tile-delta UI Context URLs do not leak raw custom-protocol src', () => {
  const task = {
    type: 'Planning',
    subType: 'Step',
    status: 'finished',
    param: {
      stepId: 2,
      action: 'Tap',
      images: [{ url: 'history.png', width: 200, height: 160 }],
    },
    uiContext: {
      screenshot: {
        base64: 'midscene-delta:frame-2',
        capturedAt: new Date(2026, 11, 14, 9, 5, 3, 42).getTime(),
      },
      shotSize: { width: 200, height: 160 },
    },
    output: { calls: [] },
  } as unknown as ExecutionTask;
  const markup = renderToStaticMarkup(<StepFrames task={task} />);
  expect(markup).toContain('history.png');
  expect(markup).not.toContain('src="midscene-delta:frame-2"');
});
