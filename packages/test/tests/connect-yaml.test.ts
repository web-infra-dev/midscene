import { serveDevice } from '@midscene/connect/server';
import { getLegacyYamlPlayerState } from '@midscene/core/internal/yaml-runtime';
import { afterAll, beforeAll, describe, expect, it } from '@rstest/core';
import {
  createYamlAgent,
  createYamlPlayer,
} from '../src/runtime/create-yaml-player';

let served: Awaited<ReturnType<typeof serveDevice>>;
beforeAll(async () => {
  served = await serveDevice(
    {
      name: 'yaml-device',
      description: 'YAML device context',
      connect: () => ({
        screenshot: () =>
          Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGNQaHgARwzEcQBkUhgBQc3Y3wAAAABJRU5ErkJggg==',
            'base64',
          ),
        size: () => ({ width: 4, height: 4 }),
        actions: { homeButton: async () => {} },
      }),
    },
    { port: 0, token: 'yaml-test' },
  );
});
afterAll(async () => {
  await served?.close();
});

describe('Connect YAML target', () => {
  it('creates an authenticated agent with YAML options and owned cleanup', async () => {
    const { agent, freeFn } = await createYamlAgent('connect.yaml', {
      connect: { url: served.url, token: 'yaml-test' },
      agent: {
        generateReport: false,
        waitAfterAction: 42,
        aiActContext: 'custom context',
      },
    });
    try {
      expect(agent.interface.interfaceType).toBe('midscene-connect');
      expect((agent as any).opts.waitAfterAction).toBe(42);
      expect((agent as any).opts.aiActContext).toBe('custom context');
      expect(freeFn.map((fn) => fn.name)).toEqual(['destroy_connect_agent']);
    } finally {
      for (const cleanup of freeFn) await cleanup.fn();
    }
  });

  it('uses environment defaults and records the Connect platform', async () => {
    const oldUrl = process.env.MIDSCENE_CONNECT_URL;
    const oldToken = process.env.MIDSCENE_CONNECT_TOKEN;
    process.env.MIDSCENE_CONNECT_URL = served.url;
    process.env.MIDSCENE_CONNECT_TOKEN = 'yaml-test';
    try {
      const player = await createYamlPlayer('connect.yaml', {
        connect: {},
        agent: { generateReport: false },
        tasks: [{ name: 'wait', flow: [{ sleep: 1 }] }],
      });
      await player.run();
      expect(player.status).toBe('done');
      expect(getLegacyYamlPlayerState(player).executionRecord?.platform).toBe(
        'connect',
      );
    } finally {
      if (oldUrl === undefined)
        Reflect.deleteProperty(process.env, 'MIDSCENE_CONNECT_URL');
      else process.env.MIDSCENE_CONNECT_URL = oldUrl;
      if (oldToken === undefined)
        Reflect.deleteProperty(process.env, 'MIDSCENE_CONNECT_TOKEN');
      else process.env.MIDSCENE_CONNECT_TOKEN = oldToken;
    }
  });

  it.each(['android', 'ios', 'harmony', 'computer', 'interface', 'web'])(
    'rejects connect alongside %s',
    async (target) => {
      await expect(
        createYamlAgent('connect.yaml', { connect: {}, [target]: {} }),
      ).rejects.toThrow(/Only one target/);
    },
  );

  it('reports invalid configuration and authentication failures', async () => {
    await expect(
      createYamlAgent('connect.yaml', { connect: null as any }),
    ).rejects.toThrow(/connect must be/);
    await expect(
      createYamlAgent('connect.yaml', { connect: { url: 1 as any } }),
    ).rejects.toThrow(/connect.url/);
    await expect(
      createYamlAgent('connect.yaml', {
        connect: { url: served.url, token: 'wrong' },
      }),
    ).rejects.toThrow(/bearer token/);
  });
});
