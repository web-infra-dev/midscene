import { createReportCliCommands } from '@midscene/core';
import type { BaseMidsceneTools } from '@midscene/shared/agent-tools/base-tools';
import { runToolsCLI } from '@midscene/shared/cli';
import { version } from '../package.json';

export async function runReportCommand(rawArgs: string[]) {
  await runToolsCLI(
    {
      initTools: async () => undefined,
      destroy: async () => undefined,
      getToolDefinitions: () => [],
    } as unknown as BaseMidsceneTools,
    'midscene',
    {
      argv: rawArgs,
      version,
      extraCommands: createReportCliCommands(),
    },
  );
}
