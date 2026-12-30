import * as planningActual from '@/ai-model/workflows/planning' with {
  rstest: 'importActual',
};
import { beforeEach, describe, expect, it, rs } from '@rstest/core';

rs.mock('@/ai-model/workflows/planning', () => ({
  ...planningActual,
  standardPlan: rs.fn(),
}));
rs.mock('@/agent/utils', { spy: true });

import { Agent, type AgentOpt } from '@/agent';
import { commonContextParser } from '@/agent/utils';
import { standardPlan } from '@/ai-model/workflows/planning';
import { defineActionInput, defineActionTap } from '@/device';
import { ScreenshotItem } from '@/screenshot-item';
import type { DeviceAction } from '@/types';

const screenshot =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const uiContext = {
  screenshot: ScreenshotItem.create(screenshot, Date.now()),
  shotSize: { width: 100, height: 100 },
  shrunkShotToLogicalRatio: 1,
};

const locatedPasswordField = {
  locatedPixelResult: { center: [30, 40] },
  cacheable: false,
};

function setup(options: AgentOpt = {}) {
  const typeText = rs.fn(async () => {});
  const nestedParams: unknown[] = [];
  const actions: DeviceAction[] = [
    {
      ...defineActionInput({
        clearInput: async () => {},
        keyboardPress: async () => {},
        typeText,
      }),
      delayBeforeRunner: 0,
    },
    {
      ...defineActionTap(async () => {}),
      delayBeforeRunner: 0,
    },
    {
      name: 'NestedAction',
      call: async (param) => {
        nestedParams.push(param);
      },
      delayBeforeRunner: 0,
    },
  ];
  const device = {
    interfaceType: 'playwright',
    actionSpace: () => actions,
    rectMatchesCacheFeature: rs.fn(async () => ({
      left: 10,
      top: 20,
      width: 10,
      height: 10,
    })),
    beforeInvokeAction: rs.fn(async () => {}),
    defaultActionWait: rs.fn(async () => {}),
    afterInvokeAction: rs.fn(async () => {}),
    openFrameSource: rs.fn(),
    screenshotBase64: rs.fn(async () => screenshot),
    evaluateJavaScript: rs.fn(async () => 'value'),
    destroy: rs.fn(async () => {}),
  };
  const agent = new Agent(device as any, {
    modelConfig: {
      MIDSCENE_MODEL_NAME: 'qwen2.5-vl-max',
      MIDSCENE_MODEL_FAMILY: 'qwen2.5-vl',
      MIDSCENE_MODEL_API_KEY: 'test-key',
      MIDSCENE_MODEL_BASE_URL: 'https://api.sample.com/v1',
    },
    generateReport: false,
    autoPrintReportMsg: false,
    waitAfterAction: 0,
    ...options,
  });
  return { agent, typeText, nestedParams };
}

function mockInputPlan(value: string) {
  rs.mocked(standardPlan).mockResolvedValue({
    actions: [
      {
        type: 'Input',
        param: {
          value,
          locate: locatedPasswordField,
        },
        thought: '',
      },
    ],
    yamlFlow: [],
    shouldContinuePlanning: false,
    log: '',
    rawResponse: '',
  });
}

describe('Agent secret resolution', () => {
  beforeEach(() => {
    rs.mocked(standardPlan).mockReset();
    rs.mocked(commonContextParser).mockResolvedValue(uiContext);
  });

  it('resolves configured secrets for aiAct without exposing them to the LLM or report', async () => {
    const { agent, typeText } = setup({
      secrets: { password: 's3cr3t-password' },
    });
    mockInputPlan('{{secret:password}}');

    await agent.aiAct('Log in with password {{secret:password}}');

    expect(typeText).toHaveBeenCalledWith(
      's3cr3t-password',
      expect.objectContaining({ replace: true }),
    );

    const plannerPrompt = rs.mocked(standardPlan).mock.calls[0]?.[0];
    expect(plannerPrompt.text).toContain('{{secret:password}}');
    expect(plannerPrompt.text).not.toContain('s3cr3t-password');

    const dump = JSON.stringify(agent.dump);
    expect(dump).toContain('{{secret:password}}');
    expect(dump).not.toContain('s3cr3t-password');
  });

  it('keeps placeholders in action plans for direct input', async () => {
    const { agent } = setup({
      secrets: { password: 's3cr3t-password' },
    });
    const callAction = rs
      .spyOn(agent, 'callActionInActionSpace')
      .mockResolvedValue(undefined as never);

    await agent.input('the password field', {
      value: '{{secret:password}}',
    });

    expect(callAction).toHaveBeenCalledWith(
      'Input',
      expect.objectContaining({
        value: '{{secret:password}}',
        locate: expect.objectContaining({ prompt: 'the password field' }),
      }),
    );
  });

  it('resolves secrets for direct action-space input and keeps the report redacted', async () => {
    const { agent, typeText } = setup({
      secrets: { password: 's3cr3t-password' },
    });

    await agent.callActionInActionSpace('Input', {
      value: '{{secret:password}}',
      locate: locatedPasswordField,
    });

    expect(typeText).toHaveBeenCalledWith(
      's3cr3t-password',
      expect.objectContaining({ replace: true }),
    );
    const dump = JSON.stringify(agent.dump);
    expect(dump).toContain('{{secret:password}}');
    expect(dump).not.toContain('s3cr3t-password');
  });

  it('resolves secrets in nested action parameters', async () => {
    const { agent, nestedParams } = setup({
      secrets: { token: 'nested-secret' },
    });
    await agent.callActionInActionSpace('NestedAction', {
      payload: { headers: ['Authorization: Bearer {{secret:token}}'] },
    });

    expect(nestedParams).toEqual([
      { payload: { headers: ['Authorization: Bearer nested-secret'] } },
    ]);
    const dump = JSON.stringify(agent.dump);
    expect(dump).toContain('{{secret:token}}');
    expect(dump).not.toContain('nested-secret');
  });

  it('throws before executing when a referenced secret is missing', async () => {
    const { agent, typeText } = setup({
      secrets: { password: 's3cr3t-password' },
    });
    mockInputPlan('{{secret:missing}}');

    await expect(agent.aiAct('Log in with {{secret:missing}}')).rejects.toThrow(
      'Secret "missing" not found in secrets configuration',
    );
    expect(typeText).not.toHaveBeenCalled();
  });

  it('throws when placeholders exist but no secrets are configured', async () => {
    const { agent, typeText } = setup();
    mockInputPlan('{{secret:password}}');

    await expect(
      agent.aiAct('Log in with {{secret:password}}'),
    ).rejects.toThrow('Secret placeholder(s) found but no secrets configured');
    expect(typeText).not.toHaveBeenCalled();
  });
});
