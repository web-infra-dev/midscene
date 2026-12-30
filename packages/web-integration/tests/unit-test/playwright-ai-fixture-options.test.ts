import { beforeEach, describe, expect, it, rs } from '@rstest/core';

const mockState = rs.hoisted(() => ({
  ctorOpts: [] as any[],
  instances: [] as any[],
}));

rs.mock('@/playwright/agent', () => {
  class MockPlaywrightAgent {
    reportFile?: string;

    constructor(_page: any, opts: any) {
      mockState.ctorOpts.push(opts);
      mockState.instances.push(this);
      this.reportFile = opts?.generateReport ? 'mock-report.html' : undefined;
    }

    async destroy() {}
  }

  return {
    PlaywrightAgent: MockPlaywrightAgent,
  };
});

import { PlaywrightAiFixture } from '@/playwright/ai-fixture';

describe('PlaywrightAiFixture option forwarding', () => {
  it('provides short and legacy fixtures together', () => {
    const fixtures = PlaywrightAiFixture();
    for (const key of [
      'act',
      'assert',
      'query',
      'tap',
      'waitFor',
      'aiAct',
      'aiAssert',
      'aiQuery',
      'ai',
    ]) {
      expect(fixtures).toHaveProperty(key, expect.any(Function));
    }
  });

  beforeEach(() => {
    mockState.ctorOpts.length = 0;
    mockState.instances.length = 0;
  });

  const createPage = () =>
    ({
      on: rs.fn(),
    }) as any;

  const createTestInfo = () =>
    ({
      testId: 'test-id',
      titlePath: ['fixture.spec.ts', 'forwards options'],
      annotations: [],
      retry: 0,
    }) as any;

  it('should forward fixture-level AgentOpt and WebPageOpt to the first agent creation', async () => {
    const waitForActionReady = rs.fn(async () => {});
    const fixture = PlaywrightAiFixture({
      autoPrintReportMsg: false,
      outputFormat: 'html-and-external-assets',
      replanningCycleLimit: 9,
      waitAfterAction: 120,
      waitForActionReady,
      aiActContext: 'fixture-level-context',
      useDeviceTime: true,
      enableTouchEventsInActionSpace: true,
      enableWebMCP: true,
      forceChromeSelectRendering: true,
    });

    await fixture.ai({ page: createPage() }, async () => {}, createTestInfo());

    expect(mockState.ctorOpts).toHaveLength(1);
    expect(mockState.ctorOpts[0]).toMatchObject({
      autoPrintReportMsg: false,
      outputFormat: 'html-and-external-assets',
      replanningCycleLimit: 9,
      waitAfterAction: 120,
      waitForActionReady,
      aiActContext: 'fixture-level-context',
      useDeviceTime: true,
      enableTouchEventsInActionSpace: true,
      enableWebMCP: true,
      forceChromeSelectRendering: true,
      generateReport: true,
    });
  });

  it('should allow the first agentForPage call to override fixture defaults', async () => {
    const fixture = PlaywrightAiFixture({
      autoPrintReportMsg: true,
      replanningCycleLimit: 9,
      waitAfterAction: 300,
      enableTouchEventsInActionSpace: true,
      enableWebMCP: true,
    });

    let getAgentForPage: any;
    await fixture.agentForPage(
      { page: createPage() },
      async (agentForPage: any) => {
        getAgentForPage = agentForPage;
      },
      createTestInfo(),
    );

    await getAgentForPage(createPage(), {
      autoPrintReportMsg: false,
      replanningCycleLimit: 3,
      waitAfterAction: 50,
      enableTouchEventsInActionSpace: false,
      enableWebMCP: false,
    });

    expect(mockState.ctorOpts).toHaveLength(1);
    expect(mockState.ctorOpts[0]).toMatchObject({
      autoPrintReportMsg: false,
      replanningCycleLimit: 3,
      waitAfterAction: 50,
      enableTouchEventsInActionSpace: false,
      enableWebMCP: false,
    });
  });

  it('should reuse the existing agent instead of recreating it with later overrides', async () => {
    const page = createPage();
    const fixture = PlaywrightAiFixture({
      autoPrintReportMsg: true,
    });

    let getAgentForPage: any;
    await fixture.agentForPage(
      { page },
      async (agentForPage: any) => {
        getAgentForPage = agentForPage;
      },
      createTestInfo(),
    );

    const firstAgent = await getAgentForPage(page, {
      autoPrintReportMsg: false,
    });
    const secondAgent = await getAgentForPage(page, {
      autoPrintReportMsg: true,
    });

    expect(firstAgent).toBe(secondAgent);
    expect(mockState.ctorOpts).toHaveLength(1);
    expect(mockState.ctorOpts[0]).toMatchObject({
      autoPrintReportMsg: false,
    });
  });
});
