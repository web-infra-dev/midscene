import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sleep } from '@midscene/core/utils';
import { DEFAULT_WDA_PORT } from '@midscene/shared/constants';
import { afterAll, beforeAll, describe, expect, it, rs } from '@rstest/core';
import { useDeviceSite } from '../../../../scripts/e2e/use-site';
import {
  type IOSAgent,
  agentFromWebDriverAgent,
  checkIOSEnvironment,
} from '../../src';

const siteUrl = useDeviceSite();

rs.setConfig({
  testTimeout: 240 * 1000,
  hookTimeout: 60 * 1000,
});

const diagnosticsDir = process.env.MIDSCENE_IOS_DIAGNOSTICS_DIR;
const expectedActiveTasks = [
  'Learn JS today',
  'Learn Rust tomorrow',
  'Learning AI the day after tomorrow',
] as const;
const completedTask = 'Learning AI the day after tomorrow';
const tasksAfterDelete = ['Learn JS today', completedTask] as const;
const visibleTodoListQuery =
  'string[], extract the exact text of every visible todo item label from the todo list, one string per row from top to bottom. Ignore the input box, any draft text inside it, the item counter, and the filter buttons.';

async function queryVisibleTodoListWithRetry(
  agent: IOSAgent,
  expectedTasks: readonly string[],
  logLabel: string,
): Promise<string[]> {
  let tasks: string[] = [];

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    tasks = await agent.aiQuery<string[]>(visibleTodoListQuery);
    console.log(`${logLabel} attempt ${attempt}`, tasks);
    if (
      tasks.length === expectedTasks.length &&
      expectedTasks.every((task) => tasks.includes(task))
    ) {
      return tasks;
    }
  }

  return tasks;
}

async function tapFilterUntilVisible(
  agent: IOSAgent,
  filterName: 'Completed',
  expectedTasks: readonly string[],
): Promise<string[]> {
  let tasks: string[] = [];

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await agent.aiTap(`the "${filterName}" status filter below the todo list`);
    await sleep(1000);
    tasks = await queryVisibleTodoListWithRetry(
      agent,
      expectedTasks,
      `${filterName.toLowerCase()}FilterTaskList`,
    );
    if (
      tasks.length === expectedTasks.length &&
      expectedTasks.every((task) => tasks.includes(task))
    ) {
      return tasks;
    }
    console.log(
      `${filterName} filter attempt ${attempt} did not show the expected tasks`,
      tasks,
    );
  }

  return tasks;
}

function screenshotBuffer(base64: string): Buffer {
  const match = /^data:image\/\w+;base64,(.+)$/s.exec(base64);
  if (!match) {
    throw new Error('iOS TodoMVC screenshot is not a base64 data URL');
  }
  return Buffer.from(match[1], 'base64');
}

describe('Test todo list', () => {
  let agent: IOSAgent | undefined;

  beforeAll(async () => {
    const pageUrl = siteUrl('todo-mvc.html');
    const envCheck = await checkIOSEnvironment();
    if (!envCheck.available) {
      throw new Error(`iOS environment check failed: ${envCheck.error}`);
    }

    agent = await agentFromWebDriverAgent({
      wdaPort: DEFAULT_WDA_PORT,
      wdaHost: '127.0.0.1',
      reportFileName: 'todo-mvc-ios',
      autoPrintReportMsg: false,
      aiActionContext:
        'If any browser, permission, user agreement, or cookies popup appears, close or accept it. Operate only the visible TodoMVC page.',
    });
    await agent.launch(pageUrl);
    await sleep(5000);
  });

  afterAll(async () => {
    if (!agent) {
      return;
    }

    let diagnosticsError: unknown;
    if (diagnosticsDir) {
      try {
        const resolvedDiagnosticsDir = path.resolve(diagnosticsDir);
        await mkdir(resolvedDiagnosticsDir, { recursive: true });
        const source = (await agent.runWdaRequest({
          method: 'GET',
          endpoint: '/source',
        })) as { value: string };
        await Promise.all([
          agent.interface
            .screenshotBase64()
            .then((base64) =>
              writeFile(
                path.join(resolvedDiagnosticsDir, 'todo-final.png'),
                screenshotBuffer(base64),
              ),
            ),
          writeFile(
            path.join(resolvedDiagnosticsDir, 'todo-source.xml'),
            source.value,
            'utf8',
          ),
          writeFile(
            path.join(resolvedDiagnosticsDir, 'todo-agent-dump.json'),
            `${agent.dumpDataString()}\n`,
            'utf8',
          ),
        ]);
      } catch (error) {
        diagnosticsError = error;
      }
    }

    let destroyError: unknown;
    try {
      await agent.destroy();
    } catch (error) {
      destroyError = error;
    }

    if (diagnosticsDir) {
      const resolvedDiagnosticsDir = path.resolve(diagnosticsDir);
      await writeFile(
        path.join(resolvedDiagnosticsDir, 'todo-report-metadata.json'),
        `${JSON.stringify(
          {
            platform: process.platform,
            reportFile: agent.reportFile,
            diagnosticsError:
              diagnosticsError instanceof Error
                ? diagnosticsError.message
                : diagnosticsError,
            destroyError:
              destroyError instanceof Error
                ? destroyError.message
                : destroyError,
          },
          null,
          2,
        )}\n`,
        'utf8',
      );
    }

    if (destroyError) {
      throw destroyError;
    }
  });

  it(
    'ai todo',
    async () => {
      if (!agent) {
        throw new Error('IOSAgent was not initialized');
      }

      await agent.aiAct(
        'Prepare the TodoMVC page for a clean test. Close any browser startup popup if present. If todo items already exist, delete every item with its × button. Stop when the task input is visible and the todo list is empty.',
      );
      await agent.aiAssert(
        'The TodoMVC task input is visible and there are no existing task items',
      );
      await agent.aiAct(
        'Type "Learn JS today" in the task input, then press Enter to create the task',
      );
      await agent.aiAct(
        'Type "Learn Rust tomorrow" in the task input, then press Enter to create the task',
      );
      await agent.aiAct(
        'Type "Learning AI the day after tomorrow" in the task input, then press Enter to create the task',
      );

      const allTasks = await queryVisibleTodoListWithRetry(
        agent,
        expectedActiveTasks,
        'allTaskList',
      );
      expect(allTasks).toEqual(
        expect.arrayContaining([...expectedActiveTasks]),
      );
      expect(allTasks).toHaveLength(expectedActiveTasks.length);

      await agent.aiTap(
        'the text label "Learn Rust tomorrow" in the task row, away from its checkbox',
      );
      await agent.aiTap(
        'the delete button (×) at the right edge of the "Learn Rust tomorrow" task row',
      );
      const remainingTasks = await queryVisibleTodoListWithRetry(
        agent,
        tasksAfterDelete,
        'remainingTaskList',
      );
      expect(remainingTasks).toEqual(
        expect.arrayContaining([...tasksAfterDelete]),
      );
      expect(remainingTasks).toHaveLength(tasksAfterDelete.length);

      await agent.aiTap(
        'the checkbox immediately to the left of "Learning AI the day after tomorrow"',
      );

      const completedTasks = await tapFilterUntilVisible(agent, 'Completed', [
        completedTask,
      ]);
      expect(completedTasks).toEqual([completedTask]);

      const placeholder = await agent.aiQuery<string>(
        'string, return the placeholder text in the input box',
      );
      expect(placeholder).toBe('What needs to be done?');
    },
    1200 * 1000,
  );
});
