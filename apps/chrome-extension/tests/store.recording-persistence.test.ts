import type { ChromeRecordedEvent } from '@midscene/recorder-ui';
import { afterEach, beforeEach, expect, it, rs } from '@rstest/core';
import { recordLogger } from '../src/extension/recorder/logger';
import { useRecordStore, useRecordingSessionStore } from '../src/store';
import { dbManager } from '../src/utils/indexedDB';
rs.mock('../src/utils/indexedDB', () => ({
  dbManager: {
    updateSession: rs.fn(),
    getAllSessions: rs.fn(),
    setRecordingState: rs.fn(),
    clearRecordingEvents: rs.fn(),
  },
  initializeDB: rs.fn(),
}));
rs.mock('../src/extension/recorder/logger', () => ({
  recordLogger: { info: rs.fn(), error: rs.fn() },
}));
const events = ['a', 'b'].map(
  (hashId) =>
    ({
      hashId,
      type: 'click',
      timestamp: 1,
      pageInfo: { width: 1280, height: 720 },
      screenshotBefore: 'large-image-data',
    }) satisfies ChromeRecordedEvent,
);
beforeEach(() => {
  rs.useFakeTimers();
  rs.clearAllMocks();
  useRecordStore.setState({ events: [], isRecording: true });
  useRecordingSessionStore.setState({
    currentSessionId: 's',
    sessions: [
      {
        id: 's',
        name: 'session',
        createdAt: 1,
        updatedAt: 2,
        status: 'idle',
        events,
      },
    ],
  });
});
afterEach(() => {
  rs.useRealTimers();
});

it.each(['timeout', 'stop'])(
  'coalesces writes and flushes once on %s',
  async (trigger) => {
    const store = useRecordStore.getState();
    await store.addEvent(events[0]);
    await rs.advanceTimersByTimeAsync(1500);
    await store.addEvent(events[1]);
    await rs.advanceTimersByTimeAsync(500);
    expect(dbManager.updateSession).not.toHaveBeenCalled();
    if (trigger === 'stop') await store.setIsRecording(false);
    else await rs.advanceTimersByTimeAsync(1500);
    expect(dbManager.updateSession).toHaveBeenCalledWith(
      's',
      expect.objectContaining({ events }),
    );
    await rs.advanceTimersByTimeAsync(3000);
    expect(dbManager.updateSession).toHaveBeenCalledTimes(1);
  },
);

it('preserves in-memory events on rename and logs metadata only', async () => {
  const { updateSession } = useRecordingSessionStore.getState();
  await updateSession('s', { name: 'renamed' });
  expect(useRecordingSessionStore.getState().sessions[0].events).toBe(events);
  await updateSession('s', { events: events.slice(1) });
  expect(useRecordingSessionStore.getState().sessions[0]).toMatchObject({
    name: 'renamed',
    eventCount: 1,
  });
  expect(dbManager.getAllSessions).not.toHaveBeenCalled();
  expect(recordLogger.info).toHaveBeenCalledWith('Updating session', {
    sessionId: 's',
    updateKeys: ['events'],
    eventsCount: 1,
  });
  expect(JSON.stringify(rs.mocked(recordLogger.info).mock.calls)).not.toContain(
    'large-image-data',
  );
});
