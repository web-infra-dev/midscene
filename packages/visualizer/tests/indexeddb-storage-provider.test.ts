import { IndexedDBManager } from '@midscene/shared/baseDB';
import { afterEach, describe, expect, it, rs } from '@rstest/core';
import { IndexedDBStorageProvider } from '../src/component/universal-playground/providers/indexeddb-storage-provider';
import type { InfoListItem } from '../src/types';

afterEach(() => {
  rs.unstubAllGlobals();
  rs.restoreAllMocks();
});

function setup() {
  const store = { clear: rs.fn(), put: rs.fn() };
  const tx = {
    objectStore: () => store,
    abort: rs.fn(),
    oncomplete: () => {},
    onabort: () => {},
    error: null as Error | null,
  };
  const transaction = rs.fn(() => tx);
  const request = { result: { transaction }, onsuccess: () => {} };
  rs.stubGlobal('indexedDB', { open: () => request });
  const provider = new IndexedDBStorageProvider();
  request.onsuccess();
  return { provider, transaction, tx, store };
}

function message(id: number): InfoListItem {
  return {
    id: String(id),
    type: 'user',
    content: 'hello',
    timestamp: new Date(id),
  };
}

describe('Playground message persistence', () => {
  it('replaces the latest 100 messages in one transaction and waits for commit', async () => {
    const { provider, transaction, tx, store } = setup();
    const messages = Array.from({ length: 101 }, (_, index) => message(index));
    messages.push({ ...message(101), type: 'result', result: null });
    const done = rs.fn();
    const saving = provider.saveMessages(messages).then(done);
    await new Promise((resolve) => setImmediate(resolve));

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(transaction).toHaveBeenCalledWith(
      'playground_messages',
      'readwrite',
    );
    expect(store.clear).toHaveBeenCalledTimes(1);
    expect(store.put).toHaveBeenCalledTimes(100);
    expect(store.put).toHaveBeenNthCalledWith(1, {
      id: '2',
      data: message(2),
      timestamp: 2,
    });
    expect(store.put).toHaveBeenLastCalledWith({
      id: '101',
      data: { ...message(101), type: 'result', result: undefined },
      timestamp: 101,
    });
    expect(done).not.toHaveBeenCalled();
    tx.oncomplete();
    await saving;
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('aborts the clear and earlier puts when a message cannot be cloned', async () => {
    const { provider, tx, store } = setup();
    const log = rs.spyOn(console, 'error').mockImplementation(() => {});
    const error = new DOMException('Invalid data', 'DataCloneError');
    store.put
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {
        throw error;
      });
    await provider.saveMessages([message(1), message(2)]);
    expect(tx.abort).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(
      'Failed to save messages to IndexedDB',
      error,
    );
  });

  it('passes commit failures to quota cleanup, even for an empty snapshot', async () => {
    const { provider, tx, store } = setup();
    const log = rs.spyOn(console, 'error').mockImplementation(() => {});
    rs.spyOn(console, 'log').mockImplementation(() => {});
    const scan = rs
      .spyOn(IndexedDBManager.prototype, 'getAll')
      .mockResolvedValue([]);
    const saving = provider.saveMessages([]);
    await new Promise((resolve) => setImmediate(resolve));
    expect(store.clear).toHaveBeenCalledTimes(1);
    expect(store.put).not.toHaveBeenCalled();
    tx.error = new DOMException('Out of space', 'QuotaExceededError');
    tx.onabort();
    await saving;
    expect(log).toHaveBeenCalledWith(
      'Failed to save messages to IndexedDB',
      tx.error,
    );
    expect(scan).toHaveBeenCalledWith('playground_messages');
  });
});
