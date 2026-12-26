import { expect, it, rs } from '@rstest/core';
import { IndexedDBStorageProvider } from '../src/component/universal-playground/providers/indexeddb-storage-provider';
import type { InfoListItem } from '../src/types';

rs.mock('@midscene/shared/baseDB', () => ({
  IndexedDBManager: class {
    private records = new Map<string, unknown>();

    async put(store: string, record: { id: string }) {
      this.records.set(`${store}/${record.id}`, structuredClone(record));
    }

    async get(store: string, id: string) {
      return this.records.get(`${store}/${id}`);
    }
  },
  createCleanupFunction: () => async () => {},
  withErrorHandling: (operation: () => Promise<unknown>) => operation(),
}));

it('round-trips structured results without JSON serialization', async () => {
  const storage = new IndexedDBStorageProvider();
  const item: InfoListItem = {
    id: 'result-1',
    type: 'result',
    timestamp: new Date(),
    content: 'done',
    // IndexedDB supports BigInt, whereas JSON.stringify would throw.
    result: { result: 123n, error: null, reportHTML: '<html></html>' },
  };

  await storage.saveResult(item.id, item);
  expect(await storage.loadResult(item.id)).toEqual(item);
});
