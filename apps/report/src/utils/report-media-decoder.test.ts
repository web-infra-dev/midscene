import { gzipSync } from 'node:zlib';
import { describe, expect, it } from '@rstest/core';
import {
  decompressGzipBase64,
  hydrateCompressedDumpScripts,
} from './report-media-decoder';

function createMockScriptElement(initialText: string, encoding?: string) {
  const attrs = new Map<string, string>();
  if (encoding) attrs.set('data-encoding', encoding);
  return {
    textContent: initialText,
    getAttribute: (name: string) => attrs.get(name) ?? null,
    removeAttribute: (name: string) => {
      attrs.delete(name);
    },
  };
}

describe('report-media-decoder', () => {
  it('decompresses gzip-base64 payloads', async () => {
    const original = JSON.stringify({
      groupName: 'compressed-demo',
      executions: [{ id: 'e1', name: 'step-1', tasks: [] }],
    });
    const b64 = gzipSync(Buffer.from(original, 'utf-8')).toString('base64');
    const decoded = await decompressGzipBase64(b64);
    expect(decoded).toBe(original);
  });

  it('hydrates gzip-base64 dump and test-runner scripts in place', async () => {
    const dumpJson = JSON.stringify({
      groupName: 'test-group',
      executions: [],
    });
    const runnerJson = JSON.stringify({
      schemaVersion: 1,
      kind: 'test-runner',
      projects: [],
    });

    const dumpScript = createMockScriptElement(
      gzipSync(Buffer.from(dumpJson, 'utf-8')).toString('base64'),
      'gzip-base64',
    );
    const runnerScript = createMockScriptElement(
      gzipSync(Buffer.from(runnerJson, 'utf-8')).toString('base64'),
      'gzip-base64',
    );

    const mockDoc = {
      querySelectorAll: () => [dumpScript, runnerScript],
    } as unknown as Document;

    await hydrateCompressedDumpScripts(mockDoc);
    expect(dumpScript.getAttribute('data-encoding')).toBeNull();
    expect(dumpScript.textContent).toBe(dumpJson);
    expect(runnerScript.getAttribute('data-encoding')).toBeNull();
    expect(runnerScript.textContent).toBe(runnerJson);
  });
});
