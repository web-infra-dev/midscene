/** @rstest-environment jsdom */
import type { ChromeRecordedEvent } from '@midscene/recorder-ui';
import { expect, it, rs } from '@rstest/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { ProgressModal } from '../src/extension/recorder/components/ProgressModal';

const { describeEvent, generateYaml } = rs.hoisted(() => ({
  describeEvent: rs.fn(),
  generateYaml: rs.fn(async () => ({ content: 'tasks: []' })),
}));
rs.mock('../src/utils/eventOptimizer', () => ({
  generateAIDescription: describeEvent,
}));
rs.mock('../src/extension/recorder/generators', () => ({
  generateYamlTestStream: generateYaml,
}));
rs.mock('../src/extension/recorder/logger', () => ({
  recordLogger: { info: rs.fn(), error: rs.fn() },
}));
rs.mock('../src/extension/recorder/utils', () => ({
  generateRecordTitle: rs.fn(),
}));
rs.mock('../src/extension/recorder/shared/exportControlsUtils', () => ({
  stopRecordingIfActive: rs.fn(),
}));
rs.mock('../src/store', () => ({
  useRecordingSessionStore: () => ({ updateSession: rs.fn() }),
}));
rs.mock('@midscene/shared/env', () => ({
  getPreferredLanguage: () => 'en',
  globalModelConfigManager: { getModelConfig: () => ({}) },
}));
rs.mock('../src/extension/recorder/components/ProgressModal/CodeBlock', () => ({
  CodeBlock: () => null,
}));
rs.mock('../src/extension/recorder/components/ProgressModal/StepList', () => ({
  StepList: () => null,
}));
rs.mock('antd', () => ({
  Select: Object.assign(() => null, { Option: () => null }),
  AutoComplete: () => null,
  Button: () => null,
  Tooltip: () => null,
  Typography: {},
  message: { success: rs.fn(), error: rs.fn() },
}));

it('limits concurrent descriptions to three and skips navigation and scroll when stopping', async () => {
  rs.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  rs.useFakeTimers();
  const root = createRoot(document.createElement('div'));
  const events: ChromeRecordedEvent[] = (
    ['navigation', 'click', 'scroll', 'click', 'click', 'click'] as const
  ).map((type, index) => ({
    type,
    timestamp: index,
    hashId: String(index),
    pageInfo: { width: 800, height: 600 },
  }));
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  describeEvent.mockImplementation(
    async (_event: ChromeRecordedEvent, id: string) => {
      await pending;
      return `description-${id}`;
    },
  );
  try {
    await act(async () => {
      root.render(
        <ProgressModal
          isFromStopRecording
          eventsCount={events.length}
          events={events}
        />,
      );
    });
    expect(describeEvent.mock.calls.map(([, id]) => id)).toEqual([
      '1',
      '3',
      '4',
    ]);
    expect(events[0].elementDescription).toBe('navigation or scroll');
    expect(events[2].elementDescription).toBe('navigation or scroll');
    await act(async () => {
      release();
      await rs.advanceTimersByTimeAsync(1500);
    });
    expect(describeEvent).toHaveBeenCalledTimes(4);
    expect(events[5].elementDescription).toBe('description-5');
    expect(generateYaml).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => {
      root.unmount();
    });
    rs.useRealTimers();
    rs.unstubAllGlobals();
  }
});
