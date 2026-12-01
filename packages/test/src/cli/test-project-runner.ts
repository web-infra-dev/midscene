import { WorkflowExecutionFailure } from '@midscene/core/internal/test-runner';
import type { TestProjectRunOptions } from './execution-plan';
import { createTestRunLifecycleHandle } from './lifecycle-diagnostics';
import { prepareTestRun } from './prepare-test-run';
import { runPreparedTestProject } from './run-prepared-project';
import type { TestProjectRunResult } from './types';

export type { TestProjectRunOptions } from './execution-plan';
export { createTestRunId } from './prepare-test-run';
export {
  DEFAULT_TEST_FILE_SELECTION,
  discoverTestConfig,
  discoverTestFiles,
} from './project-preparation';

/** Native Test entry for cases/steps workflow documents. */
export async function runTestProject(
  options: TestProjectRunOptions = {},
): Promise<TestProjectRunResult> {
  const lifecycle = createTestRunLifecycleHandle(
    'sdk',
    options.cwd ?? process.cwd(),
  );
  lifecycle.emitInit();
  let stage: 'prepare' | 'execution' = 'prepare';
  try {
    const plan = await prepareTestRun(options, lifecycle);
    stage = 'execution';
    const result = await runPreparedTestProject(plan);
    lifecycle.emitFinish({ stage, result });
    return result;
  } catch (error) {
    lifecycle.emitFinish({
      stage,
      ...(error instanceof WorkflowExecutionFailure
        ? { result: error.result }
        : {}),
      error,
    });
    throw error;
  }
}
