import { createWebTestRunnerNodeDefinitions } from '@/common/test-runner/nodes';
import type { AgentTestRunnerNodeDefinition } from '@midscene/core/agent';
import { playwrightTestDriverAdapter } from './driver';
import { playwrightNode } from './script';

export const playwrightAgentTestRunnerNodeDefinitions: readonly AgentTestRunnerNodeDefinition[] =
  [
    ...createWebTestRunnerNodeDefinitions(playwrightTestDriverAdapter),
    playwrightNode,
  ];
