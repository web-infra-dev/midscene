import { afterEach, expect, it, rs } from '@rstest/core';
import { useTabMonitoring } from '../src/extension/recorder/hooks/useTabMonitoring';
import { dbManager } from '../src/utils/indexedDB';

rs.mock('react', () => ({
  useCallback: (callback: unknown) => callback,
  useEffect: rs.fn(),
  useState: (value: unknown) => [value, rs.fn()],
}));
rs.mock('../src/extension/recorder/logger', () => ({
  recordLogger: { info: rs.fn(), error: rs.fn() },
}));

afterEach(() => {
  rs.restoreAllMocks();
});

it('uses one config snapshot to decide whether to save navigation recovery', async () => {
  const getConfig = rs.spyOn(dbManager, 'getConfig').mockResolvedValue({
    isRecording: true,
    currentSessionId: 'session-1',
  });
  const setConfig = rs
    .spyOn(dbManager, 'setConfig')
    .mockResolvedValue(undefined);
  const { saveRecordingStateBeforeNavigation } = useTabMonitoring();

  await saveRecordingStateBeforeNavigation(7, 'https://example.com');

  expect(setConfig).toHaveBeenCalledWith({
    wasRecordingBeforeNavigation: true,
    lastRecordingTabId: 7,
    lastRecordingUrl: 'https://example.com',
    lastRecordingSessionId: 'session-1',
    lastNavigationTime: expect.any(Number),
  });
  expect(getConfig).toHaveBeenCalledOnce();
});

it('skips recovery writes when recording is idle', async () => {
  const getConfig = rs.spyOn(dbManager, 'getConfig').mockResolvedValue({
    isRecording: false,
    currentSessionId: 'session-1',
  });
  const setConfig = rs
    .spyOn(dbManager, 'setConfig')
    .mockResolvedValue(undefined);

  await useTabMonitoring().saveRecordingStateBeforeNavigation(7);

  expect(setConfig).not.toHaveBeenCalled();
  expect(getConfig).toHaveBeenCalledOnce();
});
