import { afterEach, describe, expect, it, rs } from '@rstest/core';
import {
  getStudioRecorderSessions,
  upsertStudioRecorderSession,
} from '../src/renderer/recorder/storage';
import type { StudioRecordingSession } from '../src/renderer/recorder/types';

function createSession(index: number): StudioRecordingSession {
  return {
    id: `session-${index}`,
    name: `Session ${index}`,
    status: 'completed',
    target: {
      platformId: 'web',
      label: 'Web',
      values: { url: 'https://example.com' },
    },
    events: [],
    createdAt: index,
    updatedAt: index,
  };
}

describe('studio recorder storage', () => {
  it('returns sessions evicted by the retention limit', async () => {
    let evictedSessionIds: string[] = [];
    for (let index = 0; index <= 20; index += 1) {
      evictedSessionIds = await upsertStudioRecorderSession(
        createSession(index),
      );
    }

    expect(evictedSessionIds).toEqual(['session-0']);
    expect(await getStudioRecorderSessions()).toHaveLength(20);
  });
});

// Model the requests used by storage.ts. Results arrive in request order,
// before the transaction either commits or aborts.
function stubRecorderDatabase(size: number, abortWrite?: Error) {
  const sessions = new Map(
    Array.from({ length: size }, (_, index) => {
      const session = createSession(index);
      return [session.id, session] as const;
    }),
  );
  function request<T>(result: T) {
    const req = { result } as IDBRequest<T>;
    queueMicrotask(() => req.onsuccess?.(new Event('success')));
    return req;
  }
  const store = {
    get: () => request({ value: 'asset-backed-v1' }),
    put: (session: StudioRecordingSession) => {
      sessions.set(session.id, session);
      return request(session.id);
    },
    count: () => request(sessions.size),
    getAll: rs.fn(() => request([...sessions.values()])),
    delete: (id: string) => request(sessions.delete(id)),
  };
  const db = {
    close: rs.fn(),
    transaction(name: string | string[], mode: IDBTransactionMode) {
      const tx = { objectStore: () => store } as unknown as IDBTransaction;
      setTimeout(() => {
        if (abortWrite && name === 'sessions' && mode === 'readwrite') {
          Object.assign(tx, { error: abortWrite });
          tx.onabort?.(new Event('abort'));
        } else {
          tx.oncomplete?.(new Event('complete'));
        }
      }, 0);
      return tx;
    },
  };
  rs.stubGlobal('indexedDB', { open: () => request(db) });
  return { sessions, store, db };
}

describe('studio recorder IndexedDB retention', () => {
  afterEach(() => {
    rs.unstubAllGlobals();
  });

  it('saves and replaces the twentieth session without reading history', async () => {
    const { sessions, store } = stubRecorderDatabase(19);
    const session = createSession(19);
    expect(await upsertStudioRecorderSession(session)).toEqual([]);
    session.name = 'Renamed';
    expect(await upsertStudioRecorderSession(session)).toEqual([]);
    expect(sessions.size).toBe(20);
    expect(sessions.get(session.id)?.name).toBe('Renamed');
    expect(store.getAll).not.toHaveBeenCalled();
  });

  it('trims by last update after insert, even for an older incoming session', async () => {
    const { sessions } = stubRecorderDatabase(20);
    const first = createSession(0);
    await upsertStudioRecorderSession({ ...first, updatedAt: 30 });
    expect(await upsertStudioRecorderSession(createSession(20))).toEqual([
      'session-1',
    ]);
    const stale = { ...createSession(21), updatedAt: 0 };
    expect(await upsertStudioRecorderSession(stale)).toEqual([stale.id]);
    expect(sessions.size).toBe(20);
    expect(sessions.has(first.id)).toBe(true);
  });

  it('returns every expired ID in order when the store already exceeds the limit', async () => {
    const { sessions } = stubRecorderDatabase(22);
    expect(await upsertStudioRecorderSession(createSession(22))).toEqual([
      'session-2',
      'session-1',
      'session-0',
    ]);
    expect(sessions.size).toBe(20);
  });

  it('rejects a failed commit without trimming', async () => {
    const failure = new Error('Write aborted');
    const { store, db } = stubRecorderDatabase(20, failure);
    await expect(upsertStudioRecorderSession(createSession(20))).rejects.toBe(
      failure,
    );
    expect(store.getAll).not.toHaveBeenCalled();
    expect(db.close).toHaveBeenCalledOnce();
  });
});
