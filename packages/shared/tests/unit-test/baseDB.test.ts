import { IndexedDBManager, createCleanupFunction } from '@/baseDB';
import { afterEach, describe, expect, it, rs } from '@rstest/core';

function request(result: unknown, error?: Error) {
  const req = { result, error, onsuccess: () => {}, onerror: () => {} };
  queueMicrotask(() => (error ? req.onerror() : req.onsuccess()));
  return req;
}

function setup(keyPath = 'id', error?: Error) {
  const rows = [
    { id: 'z', timestamp: 1 },
    { id: 'a', timestamp: 2 },
    { id: 'b', timestamp: 2 },
  ];
  const index = {
    keyPath: 'timestamp',
    getAll: rs.fn(() => request(rows)),
    getAllKeys: rs.fn(() =>
      request(
        rows.map((r) => (keyPath === 'id' ? r.id : `other-${r.id}`)),
        error,
      ),
    ),
  };
  const store = {
    keyPath,
    index: rs.fn(() => index),
    delete: rs.fn((_id: string) => request(undefined)),
  };
  const db = { transaction: () => ({ objectStore: () => store }) };
  rs.stubGlobal('indexedDB', { open: () => request(db) });
  const manager = new IndexedDBManager('test', 1, [
    { name: 'results', keyPath },
  ]);
  return { manager, store, index };
}

describe('IndexedDB cleanup', () => {
  afterEach(() => {
    rs.unstubAllGlobals();
    rs.restoreAllMocks();
  });

  it('evicts in timestamp and primary key order without reading payloads', async () => {
    const { manager, store, index } = setup();
    await createCleanupFunction(manager, 'results', 1)();
    expect(store.index).toHaveBeenCalledWith('timestamp');
    expect(index.getAllKeys).toHaveBeenCalledTimes(1);
    expect(index.getAll).not.toHaveBeenCalled();
    expect(store.delete.mock.calls).toEqual([['z'], ['a']]);
  });

  it('retains every row at the limit without reading payloads', async () => {
    const { manager, store, index } = setup();
    await createCleanupFunction(manager, 'results', 3)();
    expect(index.getAll).not.toHaveBeenCalled();
    expect(store.delete).not.toHaveBeenCalled();
  });

  it('uses record ids when the primary key is another field', async () => {
    const { manager, store, index } = setup('uuid');
    await createCleanupFunction(manager, 'results', 2)();
    expect(index.getAllKeys).not.toHaveBeenCalled();
    expect(index.getAll).toHaveBeenCalledTimes(1);
    expect(store.delete.mock.calls).toEqual([['z']]);
  });

  it('still evicts where the index lacks getAllKeys', async () => {
    const { manager, store, index } = setup();
    Object.defineProperty(index, 'getAllKeys', { value: undefined });
    await createCleanupFunction(manager, 'results', 2)();
    expect(index.getAll).toHaveBeenCalledTimes(1);
    expect(store.delete.mock.calls).toEqual([['z']]);
  });

  it('respects managers that filter or reorder getAll results', async () => {
    const { manager, store, index } = setup();
    rs.spyOn(manager, 'getAll').mockResolvedValue([
      { id: 'b', timestamp: 3 },
      { id: 'a', timestamp: 2 },
    ]);
    await createCleanupFunction(manager, 'results', 1)();
    expect(index.getAllKeys).not.toHaveBeenCalled();
    expect(store.delete.mock.calls).toEqual([['a']]);
  });

  it('does not use an overridden connection to select records', async () => {
    const { manager, store } = setup();
    const connection = rs.spyOn(manager, 'getDBPromise');
    await createCleanupFunction(manager, 'results', 2)();
    expect(connection).not.toHaveBeenCalled();
    expect(store.delete.mock.calls).toEqual([['z']]);
  });

  it('logs a failed key read and skips deletion', async () => {
    const error = new Error('read failed');
    const log = rs.spyOn(console, 'error').mockImplementation(() => {});
    const { manager, store } = setup('id', error);
    await createCleanupFunction(manager, 'results', 0)();
    expect(log).toHaveBeenCalledWith('Failed to cleanup results:', error);
    expect(store.delete).not.toHaveBeenCalled();
  });
});
