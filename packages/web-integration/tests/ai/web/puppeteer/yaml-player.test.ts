import { puppeteerAgentForTarget } from '@/puppeteer/agent-launcher';
import type { MidsceneYamlScriptWebEnv } from '@midscene/core';
import { ScriptPlayer, parseYamlScript } from '@midscene/core/yaml';
import { assert } from '@midscene/shared/utils';
import { describe, expect, rs, test } from '@rstest/core';
import { useSite } from '../../../../../../scripts/e2e/use-site';
import { DEFAULT_TEST_TIMEOUT } from './test-utils';

const siteUrl = useSite();

const runYaml = async (yamlString: string, ignoreStatusAssertion = false) => {
  const script = parseYamlScript(yamlString);
  const statusUpdate = rs.fn();
  const player = new ScriptPlayer<MidsceneYamlScriptWebEnv>(
    script,
    puppeteerAgentForTarget,
    statusUpdate,
  );
  await player.run();
  if (!ignoreStatusAssertion) {
    const taskError = player.taskStatusList.find(
      (taskStatus) => taskStatus.status === 'error',
    )?.error;
    assert(
      player.status === 'done',
      player.errorInSetup?.message ||
        taskError?.message ||
        `YAML player ended with status "${player.status}"`,
    );
    expect(statusUpdate).toHaveBeenCalled();
  }
  return {
    player,
    statusUpdate,
  };
};

// YAML serializes both assertion mismatches and provider failures as errors.
function expectFoodAssertionFailure(
  player: ScriptPlayer<MidsceneYamlScriptWebEnv>,
) {
  const task = player.taskStatusList[0];
  expect(task.status).toBe('error');
  expect(task.error?.message).toContain(
    'Assertion failed: this is a food delivery service app',
  );
  expect(task.error?.message).not.toMatch(
    /AI model request failed|failed to call .*model service/i,
  );
}

describe(
  'YAML player - AI e2e',
  () => {
    test('cookie', async () => {
      const yamlString = `
      target:
        url: ${siteUrl('cookies')}
        cookie: ./tests/ai/fixtures/cookie/local.json
      tasks:
        - name: check cookie
          flow:
            - aiAssert: the value of midscene_foo is "bar"
    `;
      await runYaml(yamlString);
    });

    test('local server - lazy response', async () => {
      const yamlString = `
      target:
        url: ${siteUrl('slow.html')}
        waitForNetworkIdle:
          # Longer than Puppeteer’s 500 ms idle period, shorter than /slow.
          timeout: 1000
          continueOnNetworkIdleError: false
      tasks:
        - name: check content
          flow:
            - aiAssert: the response is "Hello, world!"
    `;

      await expect(async () => {
        await runYaml(yamlString);
      }).rejects.toThrow(/TimeoutError/i);
    });

    test('stop on task error', async () => {
      const yamlString = `
      target:
        url: ${siteUrl('search.html')}
      tasks:
        - name: assert1
          flow:
            - aiAssert: the page has a search box
            - aiAssert: this is a food delivery service app
        - name: assert2
          flow:
            - aiAssert: this is a search engine
      `;

      const { player } = await runYaml(yamlString, true);
      expect(player.status).toBe('error');
      expectFoodAssertionFailure(player);
      expect(player.taskStatusList[1].status).toBe('init');
    });

    test('allow continue on task error', async () => {
      const yamlString = `
      target:
        url: ${siteUrl('search.html')}
      tasks:
        - name: assert1
          continueOnError: true
          flow:
            - aiAssert: the page has a search box
            - aiAssert: this is a food delivery service app
        - name: assert2
          flow:
            - aiAssert: this is a search engine
      `;
      const { player } = await runYaml(yamlString, true);
      expect(player.status).toBe('done');
      expectFoodAssertionFailure(player);
      expect(player.taskStatusList[1].status).toBe('done');
    });
  },
  DEFAULT_TEST_TIMEOUT,
);
