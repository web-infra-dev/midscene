import { fileURLToPath } from 'node:url';
import { agentOverConnectProtocol } from '@midscene/connect';
import { Agent } from '@midscene/core/agent';
import type { NodeExecutionContext } from '@midscene/test';
import { defineFileSetup, defineTestProject } from '@midscene/test/config';
import { createMidsceneNodes } from '@midscene/test/midscene';
import { config as loadEnv } from 'dotenv';

loadEnv({ path: fileURLToPath(new URL('.env', import.meta.url)) });

interface FileContext {
  agent: Agent;
}

const getAgent = ({ context }: NodeExecutionContext<unknown, FileContext>) => {
  return context.agent;
};

const fileSetup = defineFileSetup<FileContext, undefined>({
  name: 'connect',
  async setup({ env, onTeardown }) {
    const agent = await agentOverConnectProtocol({
      url: env.MIDSCENE_CONNECT_URL || undefined,
      token: env.MIDSCENE_CONNECT_TOKEN || undefined,
    });
    onTeardown(() => agent.destroy());
    return { agent };
  },
});

export default defineTestProject<FileContext, undefined>({
  projects: [
    {
      name: 'connect',
      fileSetup,
      maxConcurrentFiles: 1,
      files: { include: ['cases/**/*.{yaml,yml}'] },
    },
  ],
  nodes: [
    ...createMidsceneNodes<FileContext>({
      agentClass: Agent,
      getAgent,
    }),
  ],
  test: { maxConcurrentFiles: 1, bail: 1, testTimeout: 360_000 },
});
