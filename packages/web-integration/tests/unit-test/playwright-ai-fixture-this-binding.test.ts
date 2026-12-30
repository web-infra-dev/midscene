import { PlaywrightAiFixture } from '@/playwright/ai-fixture';
import { expect, it, rs } from '@rstest/core';

rs.mock('@playwright/test', () => ({
  test: { step: (_name: string, run: () => Promise<void>) => run() },
}));

rs.mock('@/playwright/agent', () => ({
  PlaywrightAgent: class {
    constructor(private readonly page: unknown) {}
    async aiTap(...args: unknown[]) {
      return { page: this.page, args };
    }
    async aiQuery(...args: unknown[]) {
      return { page: this.page, args };
    }
  },
}));

it.each(['aiTap', 'aiQuery'] as const)(
  'binds %s to the agent created for this page and forwards its arguments',
  async (method) => {
    const fixture = PlaywrightAiFixture();
    const page = { on: rs.fn() };
    const options = { deepLocate: true };
    await fixture[method](
      { page: page as any },
      async (invoke: (...args: unknown[]) => Promise<unknown>) => {
        const result = await invoke('target', options);
        expect(result).toEqual({ page, args: ['target', options] });
      },
      {
        testId: method,
        titlePath: ['fixture.spec.ts', method],
        annotations: [],
        retry: 0,
      } as any,
    );
  },
);
