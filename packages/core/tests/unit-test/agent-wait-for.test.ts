import { Agent } from '@/agent';
import type { AbstractInterface } from '@/device';
import { ScreenshotItem } from '@/screenshot-item';
import type { ServiceDump } from '@/types';
import { afterEach, describe, expect, it, rs } from '@rstest/core';

describe('waitFor check start window', () => {
  afterEach(() => {
    rs.useRealTimers();
    rs.restoreAllMocks();
  });

  it.each([
    { duration: 101, ready: false, checks: 1, timesOut: true },
    { duration: 101, ready: true, checks: 1, timesOut: false },
    { duration: 100, ready: false, checks: 2, timesOut: false },
  ])(
    'handles a first check taking $duration ms with ready=$ready',
    async ({ duration, ready, checks, timesOut }) => {
      rs.useFakeTimers();
      const agent = new Agent(
        {
          interfaceType: 'static',
          actionSpace: () => [],
        } as unknown as AbstractInterface,
        {
          generateReport: false,
          modelConfig: {
            MIDSCENE_MODEL_NAME: 'test-model',
            MIDSCENE_MODEL_BASE_URL: 'https://example.invalid/v1',
            MIDSCENE_MODEL_API_KEY: 'test-key',
          },
        },
      );
      rs.spyOn(agent, 'getUIContext').mockResolvedValue({
        screenshot: ScreenshotItem.create('mock-screenshot', Date.now()),
        shotSize: { width: 100, height: 100 },
        shrunkShotToLogicalRatio: 1,
      });
      const dump = { taskInfo: {} } as ServiceDump;
      const extract = rs
        .spyOn(agent.service, 'extract')
        .mockImplementationOnce(async () => {
          rs.setSystemTime(Date.now() + duration);
          return {
            data: { StatementIsTruthy: ready },
            thought: 'still loading',
            dump,
          };
        })
        .mockResolvedValue({ data: { StatementIsTruthy: true }, dump });

      try {
        const pending = agent.waitFor('ready', {
          timeoutMs: 100,
          checkIntervalMs: 50,
        });
        if (timesOut) {
          await expect(pending).rejects.toThrow(
            'waitFor timeout: still loading',
          );
        } else {
          await expect(pending).resolves.toBeUndefined();
        }
        expect(extract).toHaveBeenCalledTimes(checks);
      } finally {
        await agent.destroy();
      }
    },
  );
});
