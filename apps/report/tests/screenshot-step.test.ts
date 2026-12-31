import type { GroupedActionDump } from '@midscene/core';
import { expect, it } from '@rstest/core';
import { useExecutionDump } from '../src/components/store';

it('opens a single screenshot step without replay metadata', async () => {
  const task = {
    type: 'Log',
    subType: 'Screenshot',
    recorder: [{ type: 'screenshot', screenshot: { path: 'step.jpeg' } }],
  };
  const load = (tasks: unknown[]) =>
    useExecutionDump.getState().setGroupedDump({
      executions: [{ tasks }],
    } as GroupedActionDump);
  await load([task]);
  expect(useExecutionDump.getState().activeTask).toBe(task);
  await load([task, task]);
  expect(useExecutionDump.getState().activeTask).toBeFalsy();
});
